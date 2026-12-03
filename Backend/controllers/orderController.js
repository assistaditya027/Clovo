import mongoose from 'mongoose';
import crypto from 'crypto';
import Stripe from 'stripe';
import razorpay from 'razorpay';
import orderModel from '../models/orderModel.js';
import userModel from '../models/userModel.js';
import productModel from '../models/productModel.js';
import { bumpProductCacheVersion, cacheStore } from '../config/cache.js';
import { logInfo, logWarn, logError } from '../utils/logger.js';
import {
  validateOrderRequest,
  validateStripeVerifyRequest,
  validateRazorpayVerifyRequest,
  getProductIdFromItem,
} from '../validation/orderValidation.js';
import {
  buildOrderItemsFromProducts,
  calculateTotals,
  buildStripeLineItems,
} from '../services/orderPricing.js';
import {
  buildStatusEntry,
  canTransitionStatus,
} from '../services/orderLifecycle.js';
import { sendOrderConfirmation, sendOrderStatusUpdate } from '../services/emailService.js';
import { enqueueTask } from '../services/taskQueue.js';

const currency = 'inr';
const deliveryChargeEnv = Number(process.env.DELIVERY_CHARGE);
const deliveryCharge = Number.isFinite(deliveryChargeEnv) ? deliveryChargeEnv : 10;

export const timingSafeEqualHex = (expectedHex, providedHex) => {
  if (typeof expectedHex !== 'string' || typeof providedHex !== 'string') return false;
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(providedHex, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

let stripeClient = null;
const getStripe = () => {
  if (!stripeClient) {
    if (!process.env.STRIPE_SECRET_KEY) {
      throw new Error('Stripe is not configured');
    }
    stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return stripeClient;
};

let razorpayClient = null;
const getRazorpay = () => {
  if (!razorpayClient) {
    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
      throw new Error('Razorpay is not configured');
    }
    razorpayClient = new razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET,
    });
  }
  return razorpayClient;
};

const getIdempotencyKey = (req) => {
  const key = req.headers['idempotency-key'] || req.body?.idempotencyKey;
  return typeof key === 'string' ? key.trim() : '';
};

const loadProductsMap = async (items, session) => {
  const productIds = [...new Set(items.map(getProductIdFromItem).filter(Boolean).map(String))];
  const products = await productModel
    .find({ _id: { $in: productIds }, published: true })
    .session(session);
  const productsById = new Map(products.map((product) => [String(product._id), product]));
  return { productsById, productIds };
};

const reserveStock = async (items, productsById, session) => {
  for (const item of items) {
    const productId = String(getProductIdFromItem(item));
    const product = productsById.get(productId);
    const quantity = Number(item.quantity);
    const size = item.size;

    if (!product)
      throw Object.assign(new Error(`Product not found: ${productId}`), {
        code: 'PRODUCT_UNAVAILABLE',
      });
    if (!size || typeof size !== 'string' || !size.trim())
      throw Object.assign(new Error(`Size is required for ${product.name}`), {
        code: 'INVALID_SIZE',
      });
    if (!Number.isFinite(quantity) || quantity <= 0)
      throw Object.assign(new Error(`Invalid quantity for ${product.name}`), {
        code: 'INVALID_QUANTITY',
      });

    const sizeStock =
      product.stock instanceof Map ? product.stock.get(size) : product.stock?.[size];

    if (sizeStock === undefined || sizeStock === null)
      throw Object.assign(new Error(`Size ${size} is not available for ${product.name}`), {
        code: 'OUT_OF_STOCK',
      });
    if (sizeStock < quantity)
      throw Object.assign(new Error(`Insufficient stock for ${product.name} (${size})`), {
        code: 'OUT_OF_STOCK',
      });

    const updated = await productModel.updateOne(
      { _id: product._id, [`stock.${size}`]: { $gte: quantity } },
      { $inc: { [`stock.${size}`]: -quantity } },
      { session },
    );
    if (updated.modifiedCount !== 1)
      throw Object.assign(new Error(`Insufficient stock for ${product.name} (${size})`), {
        code: 'OUT_OF_STOCK',
      });
  }
};

const restockItems = async (orderItems) => {
  if (!Array.isArray(orderItems) || orderItems.length === 0) return;
  const ops = orderItems.map((item) => ({
    updateOne: {
      filter: { _id: item.productId },
      update: { $inc: { [`stock.${item.size}`]: item.quantity } },
    },
  }));
  await productModel.bulkWrite(ops);
  await bumpProductCacheVersion();
};

const queueOrderConfirmationEmail = (order, paymentMethodLabel) => {
  if (!order) return;
  enqueueTask(`order.confirmation_email.${order._id}`, async () => {
    const user = await userModel.findById(order.userId).select('email name').lean();
    if (!user?.email) return;
    await sendOrderConfirmation(user.email, {
      orderId: order._id,
      customerName: user.name || 'Customer',
      items: (order.items || []).map((item) => ({
        name: item.name,
        size: item.size,
        quantity: item.quantity,
        price: item.price,
      })),
      subtotal: (order.items || []).reduce((sum, item) => sum + item.price * item.quantity, 0),
      deliveryCharge,
      tax: 0,
      total: order.amount,
      paymentMethod: paymentMethodLabel,
    });
    logInfo('order.confirmation.email.sent', { orderId: order._id });
  });
};

/**
 * Atomically transitions an unpaid order to Cancelled and restocks items EXACTLY ONCE.
 * Prevents double-restock race conditions between webhooks, verify endpoints, and expiry sweeps.
 */
export const cancelAndRestockOrderOnce = async ({
  orderId,
  allowedStatuses = ['Payment Pending'],
  by = 'system',
  requireUnpaid = true,
}) => {
  const filter = {
    _id: orderId,
    status: { $in: allowedStatuses },
    ...(requireUnpaid ? { payment: false } : {}),
  };

  const cancelled = await orderModel.findOneAndUpdate(
    filter,
    {
      $set: { status: 'Cancelled' },
      $push: { statusHistory: buildStatusEntry('Cancelled', by) },
    },
    { new: true },
  );

  if (!cancelled) return null;

  await restockItems(cancelled.items);
  return cancelled;
};

/**
 * Atomically confirms payment for an order.
 * If the order already expired to Cancelled, attempts to re-reserve stock inside a transaction;
 * if stock is unavailable, marks status 'Refund Required' to prevent overselling.
 */
export const confirmOrderPaymentAtomically = async ({
  order,
  paymentId = '',
  paymentOrderId = '',
  gateway,
}) => {
  if (!order) return { outcome: 'missing', order: null };
  if (order.payment) return { outcome: 'already_paid', order };

  if (order.status !== 'Cancelled') {
    const updatedOrder = await orderModel.findOneAndUpdate(
      { _id: order._id, payment: false, status: { $ne: 'Cancelled' } },
      {
        $set: {
          payment: true,
          status: 'Order Placed',
          paymentId,
          ...(paymentOrderId ? { paymentOrderId } : {}),
          paymentGateway: gateway,
        },
        $push: { statusHistory: buildStatusEntry('Order Placed', 'system') },
      },
      { new: true },
    );

    if (updatedOrder) {
      await userModel.findByIdAndUpdate(updatedOrder.userId, { cartData: {} });
      queueOrderConfirmationEmail(updatedOrder, gateway);
      return { outcome: 'confirmed', order: updatedOrder };
    }
  }

  // Late-payment path: order expired/cancelled while user was paying
  const fresh = await orderModel.findById(order._id);
  if (!fresh) return { outcome: 'missing', order: null };
  if (fresh.payment) return { outcome: 'already_paid', order: fresh };

  if (fresh.status === 'Cancelled') {
    const session = await mongoose.startSession();
    try {
      let recoveredOrder = null;
      await session.withTransaction(async () => {
        const { productsById, productIds } = await loadProductsMap(fresh.items, session);
        if (productsById.size !== productIds.length) {
          throw Object.assign(new Error('Products unavailable'), { code: 'PRODUCT_UNAVAILABLE' });
        }
        await reserveStock(fresh.items, productsById, session);
        recoveredOrder = await orderModel.findOneAndUpdate(
          { _id: fresh._id, status: 'Cancelled', payment: false },
          {
            $set: {
              payment: true,
              status: 'Order Placed',
              paymentId,
              ...(paymentOrderId ? { paymentOrderId } : {}),
              paymentGateway: gateway,
            },
            $push: { statusHistory: buildStatusEntry('Order Placed', 'system') },
          },
          { new: true, session },
        );
      });

      if (recoveredOrder) {
        await bumpProductCacheVersion();
        await userModel.findByIdAndUpdate(recoveredOrder.userId, { cartData: {} });
        queueOrderConfirmationEmail(recoveredOrder, gateway);
        logInfo('order.late_payment.recovered', { orderId: recoveredOrder._id, gateway });
        return { outcome: 'confirmed', order: recoveredOrder };
      }
    } catch (err) {
      if (err?.code === 'OUT_OF_STOCK' || err?.code === 'PRODUCT_UNAVAILABLE') {
        const refundOrder = await orderModel.findOneAndUpdate(
          { _id: fresh._id, status: 'Cancelled', payment: false },
          {
            $set: {
              payment: true,
              status: 'Refund Required',
              paymentId,
              ...(paymentOrderId ? { paymentOrderId } : {}),
              paymentGateway: gateway,
            },
            $push: { statusHistory: buildStatusEntry('Refund Required', 'system') },
          },
          { new: true },
        );
        logError('order.late_payment.refund_required', {
          orderId: fresh._id,
          gateway,
          paymentId,
        });
        return { outcome: 'refund_required', order: refundOrder || fresh };
      }
      throw err;
    } finally {
      session.endSession();
    }
  }

  return { outcome: 'already_paid', order: fresh };
};

const autoCancelPendingOrders = async () => {
  const locked = await cacheStore.acquireLock('lock:auto_cancel_pending', 55);
  if (!locked) return;

  try {
    const ttlMinutes = Number(process.env.PAYMENT_PENDING_TTL_MINUTES) || 30;
    const threshold = new Date(Date.now() - ttlMinutes * 60 * 1000);

    const pendingOrders = await orderModel
      .find({
        status: 'Payment Pending',
        payment: false,
        date: { $lt: threshold },
      })
      .select('_id')
      .limit(200)
      .lean();

    for (const order of pendingOrders) {
      const cancelled = await cancelAndRestockOrderOnce({
        orderId: order._id,
        allowedStatuses: ['Payment Pending'],
        by: 'system',
      });
      if (cancelled) {
        logInfo('order.pending.auto_cancel', { orderId: order._id });
      }
    }
  } finally {
    await cacheStore.releaseLock('lock:auto_cancel_pending');
  }
};

// ── COD ───────────────────────────────────────────────────────────────────────
const placeOrder = async (req, res) => {
  try {
    const userId = req.userId;
    const { items, address } = req.validated?.body || req.body;
    const idempotencyKey = getIdempotencyKey(req);

    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });
    const validationError = validateOrderRequest({ items, address });
    if (validationError) return res.status(400).json({ success: false, message: validationError });

    if (idempotencyKey) {
      const existing = await orderModel.findOne({ userId, idempotencyKey }).lean();
      if (existing) return res.json({ success: true, orderId: existing._id, order: existing });
    }

    const session = await mongoose.startSession();
    let createdOrder = null;

    try {
      await session.withTransaction(async () => {
        const { productsById, productIds } = await loadProductsMap(items, session);
        if (productsById.size !== productIds.length)
          throw Object.assign(new Error('Some products are unavailable'), {
            code: 'PRODUCT_UNAVAILABLE',
          });

        await reserveStock(items, productsById, session);
        const orderItems = buildOrderItemsFromProducts(items, productsById);
        const { total } = calculateTotals(orderItems, deliveryCharge);

        const now = new Date();
        const [doc] = await orderModel.create(
          [
            {
              userId,
              items: orderItems,
              address,
              amount: total,
              paymentMethod: 'COD',
              paymentGateway: 'COD',
              payment: false,
              date: now,
              status: 'Order Placed',
              statusHistory: [buildStatusEntry('Order Placed', 'system', now)],
              idempotencyKey: idempotencyKey || undefined,
            },
          ],
          { session },
        );
        createdOrder = doc;
        await userModel.findByIdAndUpdate(userId, { cartData: {} }, { session });
      });

      await bumpProductCacheVersion();
      logInfo('order.cod.created', { requestId: req.id, orderId: createdOrder?._id, userId });
      queueOrderConfirmationEmail(createdOrder, 'Cash on Delivery');

      return res
        .status(201)
        .json({ success: true, orderId: createdOrder?._id, order: createdOrder });
    } catch (error) {
      if (error?.code === 11000 && idempotencyKey) {
        const existing = await orderModel.findOne({ userId, idempotencyKey }).lean();
        if (existing) return res.json({ success: true, orderId: existing._id, order: existing });
      }
      throw error;
    } finally {
      session.endSession();
    }
  } catch (error) {
    if (error?.code === 'OUT_OF_STOCK')
      return res.status(409).json({ success: false, message: error.message });
    if (error?.code === 'PRODUCT_UNAVAILABLE')
      return res.status(400).json({ success: false, message: error.message });
    if (error?.code === 'INVALID_SIZE' || error?.code === 'INVALID_QUANTITY')
      return res.status(400).json({ success: false, message: error.message });
    logError('order.cod.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to place order' });
  }
};

// ── STRIPE ────────────────────────────────────────────────────────────────────
const placeOrderStripe = async (req, res) => {
  try {
    const userId = req.userId;
    const { items, address } = req.validated?.body || req.body;
    const origin = req.headers.origin;
    const idempotencyKey = getIdempotencyKey(req);

    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });
    const validationError = validateOrderRequest({ items, address });
    if (validationError) return res.status(400).json({ success: false, message: validationError });

    if (idempotencyKey) {
      const existing = await orderModel.findOne({ userId, idempotencyKey }).lean();
      if (existing)
        return res.json({
          success: true,
          session_url: existing.paymentUrl,
          orderId: existing._id,
          order: existing,
        });
    }

    const sessionDb = await mongoose.startSession();
    let createdOrder = null;
    let orderItems = null;

    try {
      await sessionDb.withTransaction(async () => {
        const { productsById, productIds } = await loadProductsMap(items, sessionDb);
        if (productsById.size !== productIds.length)
          throw Object.assign(new Error('Some products are unavailable'), {
            code: 'PRODUCT_UNAVAILABLE',
          });

        await reserveStock(items, productsById, sessionDb);
        orderItems = buildOrderItemsFromProducts(items, productsById);
        const { total } = calculateTotals(orderItems, deliveryCharge);

        const now = new Date();
        const [doc] = await orderModel.create(
          [
            {
              userId,
              items: orderItems,
              address,
              amount: total,
              paymentMethod: 'Stripe',
              paymentGateway: 'Stripe',
              payment: false,
              date: now,
              status: 'Payment Pending',
              statusHistory: [buildStatusEntry('Payment Pending', 'system', now)],
              idempotencyKey: idempotencyKey || undefined,
            },
          ],
          { session: sessionDb },
        );
        createdOrder = doc;
      });
      await bumpProductCacheVersion();
    } catch (error) {
      if (error?.code === 11000 && idempotencyKey) {
        const existing = await orderModel.findOne({ userId, idempotencyKey }).lean();
        if (existing)
          return res.json({
            success: true,
            session_url: existing.paymentUrl,
            orderId: existing._id,
            order: existing,
          });
      }
      throw error;
    } finally {
      sessionDb.endSession();
    }

    try {
      const line_items = buildStripeLineItems(orderItems, deliveryCharge, currency);
      const stripeSession = await getStripe().checkout.sessions.create(
        {
          success_url: `${origin}/verify?success=true&orderId=${createdOrder._id}`,
          cancel_url: `${origin}/verify?success=false&orderId=${createdOrder._id}`,
          line_items,
          mode: 'payment',
          metadata: { orderId: createdOrder._id.toString(), userId },
        },
        idempotencyKey ? { idempotencyKey } : undefined,
      );

      await orderModel.findByIdAndUpdate(createdOrder._id, {
        $set: {
          paymentOrderId: stripeSession.id,
          paymentUrl: stripeSession.url,
          paymentAmount: Math.round(createdOrder.amount * 100),
          paymentCurrency: currency.toUpperCase(),
        },
      });

      logInfo('order.stripe.created', {
        requestId: req.id,
        orderId: createdOrder._id,
        userId,
        sessionId: stripeSession.id,
      });
      return res
        .status(201)
        .json({ success: true, session_url: stripeSession.url, orderId: createdOrder._id });
    } catch (error) {
      logError('order.stripe.session.error', {
        requestId: req.id,
        message: error.message,
        orderId: createdOrder?._id,
      });
      if (createdOrder) {
        await cancelAndRestockOrderOnce({
          orderId: createdOrder._id,
          allowedStatuses: ['Payment Pending'],
          by: 'system',
        });
      }
      return res.status(500).json({ success: false, message: 'Failed to create Stripe session' });
    }
  } catch (error) {
    if (error?.code === 'OUT_OF_STOCK')
      return res.status(409).json({ success: false, message: error.message });
    if (error?.code === 'PRODUCT_UNAVAILABLE')
      return res.status(400).json({ success: false, message: error.message });
    if (error?.code === 'INVALID_SIZE' || error?.code === 'INVALID_QUANTITY')
      return res.status(400).json({ success: false, message: error.message });
    logError('order.stripe.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to place Stripe order' });
  }
};

// ── VERIFY STRIPE ─────────────────────────────────────────────────────────────
const verifyStripe = async (req, res) => {
  const userId = req.userId;
  const { orderId, success } = req.validated?.body || req.body;

  try {
    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });
    const validationError = validateStripeVerifyRequest({ orderId });
    if (validationError) return res.status(400).json({ success: false, message: validationError });

    const order = await orderModel.findOne({ _id: orderId, userId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    if (order.payment) return res.json({ success: true, status: order.status, payment: true });

    const isSuccess = success === 'true' || success === true;
    if (!isSuccess) {
      await cancelAndRestockOrderOnce({
        orderId,
        allowedStatuses: ['Payment Pending'],
        by: 'system',
      });
      return res
        .status(400)
        .json({ success: false, message: 'Payment cancelled', status: 'Cancelled' });
    }

    let paymentOrderId = order.paymentOrderId;
    if (!paymentOrderId) {
      await new Promise((r) => setTimeout(r, 1500));
      const fresh = await orderModel.findOne({ _id: orderId, userId });
      if (fresh?.payment) return res.json({ success: true, status: fresh.status, payment: true });
      paymentOrderId = fresh?.paymentOrderId;
    }

    if (!paymentOrderId)
      return res.status(202).json({
        success: false,
        status: order.status,
        payment: false,
        message: 'Payment processing',
      });

    try {
      const stripeSession = await getStripe().checkout.sessions.retrieve(paymentOrderId);

      if (stripeSession.payment_status === 'paid') {
        const result = await confirmOrderPaymentAtomically({
          order,
          paymentId: stripeSession.payment_intent || '',
          paymentOrderId,
          gateway: 'Stripe',
        });

        if (result.outcome === 'refund_required') {
          return res.status(409).json({
            success: false,
            status: 'Refund Required',
            payment: true,
            message: 'Item went out of stock after checkout expired; refund required.',
          });
        }

        logInfo('order.stripe.verify.confirmed', {
          requestId: req.id,
          orderId,
          sessionId: paymentOrderId,
        });
        return res.json({ success: true, status: 'Order Placed', payment: true });
      }

      if (stripeSession.status === 'expired') {
        await cancelAndRestockOrderOnce({
          orderId,
          allowedStatuses: ['Payment Pending'],
          by: 'system',
        });
        return res
          .status(400)
          .json({ success: false, message: 'Payment session expired', status: 'Cancelled' });
      }
    } catch (stripeErr) {
      logError('order.stripe.verify.fetch_failed', {
        requestId: req.id,
        message: stripeErr.message,
        orderId,
      });
    }

    return res.status(202).json({
      success: false,
      status: order.status,
      payment: false,
      message: 'Payment processing',
    });
  } catch (error) {
    logError('order.stripe.verify.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to verify Stripe payment' });
  }
};

// ── RAZORPAY ──────────────────────────────────────────────────────────────────
const placeOrderRazorpay = async (req, res) => {
  try {
    const userId = req.userId;
    const { items, address } = req.validated?.body || req.body;
    const idempotencyKey = getIdempotencyKey(req);

    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });
    const validationError = validateOrderRequest({ items, address });
    if (validationError) return res.status(400).json({ success: false, message: validationError });

    if (idempotencyKey) {
      const existing = await orderModel.findOne({ userId, idempotencyKey }).lean();
      if (existing) {
        return res.json({
          success: true,
          order: {
            id: existing.paymentOrderId,
            amount: existing.paymentAmount,
            currency: existing.paymentCurrency || currency.toUpperCase(),
            receipt: existing._id.toString(),
          },
          orderId: existing._id,
        });
      }
    }

    const sessionDb = await mongoose.startSession();
    let createdOrder = null;
    let orderItems = null;

    try {
      await sessionDb.withTransaction(async () => {
        const { productsById, productIds } = await loadProductsMap(items, sessionDb);
        if (productsById.size !== productIds.length)
          throw Object.assign(new Error('Some products are unavailable'), {
            code: 'PRODUCT_UNAVAILABLE',
          });

        await reserveStock(items, productsById, sessionDb);
        orderItems = buildOrderItemsFromProducts(items, productsById);
        const { total } = calculateTotals(orderItems, deliveryCharge);

        const now = new Date();
        const [doc] = await orderModel.create(
          [
            {
              userId,
              items: orderItems,
              address,
              amount: total,
              paymentMethod: 'Razorpay',
              paymentGateway: 'Razorpay',
              payment: false,
              date: now,
              status: 'Payment Pending',
              statusHistory: [buildStatusEntry('Payment Pending', 'system', now)],
              idempotencyKey: idempotencyKey || undefined,
            },
          ],
          { session: sessionDb },
        );
        createdOrder = doc;
      });
      await bumpProductCacheVersion();
    } catch (error) {
      if (error?.code === 11000 && idempotencyKey) {
        const existing = await orderModel.findOne({ userId, idempotencyKey }).lean();
        if (existing)
          return res.json({
            success: true,
            order: {
              id: existing.paymentOrderId,
              amount: existing.paymentAmount,
              currency: existing.paymentCurrency || currency.toUpperCase(),
              receipt: existing._id.toString(),
            },
            orderId: existing._id,
          });
      }
      throw error;
    } finally {
      sessionDb.endSession();
    }

    try {
      const razorpayOrder = await getRazorpay().orders.create({
        amount: Math.round(createdOrder.amount * 100),
        currency: currency.toUpperCase(),
        receipt: createdOrder._id.toString(),
      });

      await orderModel.findByIdAndUpdate(createdOrder._id, {
        $set: {
          paymentOrderId: razorpayOrder.id,
          paymentAmount: razorpayOrder.amount,
          paymentCurrency: razorpayOrder.currency,
        },
      });

      logInfo('order.razorpay.created', {
        requestId: req.id,
        orderId: createdOrder._id,
        userId,
        razorpayOrderId: razorpayOrder.id,
      });
      return res.status(201).json({ success: true, order: razorpayOrder, orderId: createdOrder._id });
    } catch (error) {
      logError('order.razorpay.order.error', {
        requestId: req.id,
        message: error.message,
        orderId: createdOrder?._id,
      });
      if (createdOrder) {
        await cancelAndRestockOrderOnce({
          orderId: createdOrder._id,
          allowedStatuses: ['Payment Pending'],
          by: 'system',
        });
      }
      return res.status(500).json({ success: false, message: 'Failed to create Razorpay order' });
    }
  } catch (error) {
    if (error?.code === 'OUT_OF_STOCK')
      return res.status(409).json({ success: false, message: error.message });
    if (error?.code === 'PRODUCT_UNAVAILABLE')
      return res.status(400).json({ success: false, message: error.message });
    if (error?.code === 'INVALID_SIZE' || error?.code === 'INVALID_QUANTITY')
      return res.status(400).json({ success: false, message: error.message });
    logError('order.razorpay.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to place Razorpay order' });
  }
};

// ── VERIFY RAZORPAY ───────────────────────────────────────────────────────────
const verifyRazorpay = async (req, res) => {
  try {
    const userId = req.userId;
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderId } =
      req.validated?.body || req.body;

    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });
    const validationError = validateRazorpayVerifyRequest({
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    });
    if (validationError) return res.status(400).json({ success: false, message: validationError });
    if (!process.env.RAZORPAY_KEY_SECRET)
      return res.status(500).json({ success: false, message: 'Razorpay secret is not configured' });

    const expectedSignature = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (!timingSafeEqualHex(expectedSignature, razorpay_signature))
      return res.status(400).json({ success: false, message: 'Invalid Razorpay signature' });

    let order = await orderModel.findOne({ userId, paymentOrderId: razorpay_order_id });
    if (!order && orderId) order = await orderModel.findOne({ _id: orderId, userId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    const result = await confirmOrderPaymentAtomically({
      order,
      paymentId: razorpay_payment_id,
      paymentOrderId: razorpay_order_id,
      gateway: 'Razorpay',
    });

    if (result.outcome === 'refund_required') {
      return res.status(409).json({
        success: false,
        status: 'Refund Required',
        payment: true,
        message: 'Order expired and item went out of stock; refund required.',
      });
    }

    logInfo('order.razorpay.verify.confirmed', {
      requestId: req.id,
      orderId: order._id,
      razorpay_order_id,
    });
    return res.json({ success: true, status: 'Order Placed', payment: true });
  } catch (error) {
    logError('order.razorpay.verify.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to verify Razorpay payment' });
  }
};

// ── ALL ORDERS (Admin, paginated newest-first) ────────────────────────────────
const allOrders = async (req, res) => {
  try {
    const pageRaw = req.query?.page ?? req.body?.page ?? 1;
    const limitRaw = req.query?.limit ?? req.body?.limit ?? 50;
    const page = Math.max(Number(pageRaw) || 1, 1);
    const limit = Math.min(Math.max(Number(limitRaw) || 50, 1), 100);
    const skip = (page - 1) * limit;

    const [total, orders] = await Promise.all([
      orderModel.countDocuments({}),
      orderModel.find({}).sort({ date: -1 }).skip(skip).limit(limit).lean(),
    ]);

    return res.json({
      success: true,
      orders,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    logError('order.list.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to load orders' });
  }
};

// ── USER ORDERS (paginated newest-first) ──────────────────────────────────────
const userOrders = async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });

    const pageRaw = req.query?.page ?? req.body?.page ?? 1;
    const limitRaw = req.query?.limit ?? req.body?.limit ?? 20;
    const page = Math.max(Number(pageRaw) || 1, 1);
    const limit = Math.min(Math.max(Number(limitRaw) || 20, 1), 50);
    const skip = (page - 1) * limit;

    const [total, orders] = await Promise.all([
      orderModel.countDocuments({ userId }),
      orderModel.find({ userId }).sort({ date: -1 }).skip(skip).limit(limit).lean(),
    ]);

    return res.json({
      success: true,
      orders,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    logError('order.user.list.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to load user orders' });
  }
};

// ── SINGLE ORDER (Admin) ──────────────────────────────────────────────────────
const getOrder = async (req, res) => {
  try {
    const orderId = req.params.orderId || req.query.orderId || req.body.orderId;
    if (!orderId) return res.status(400).json({ success: false, message: 'orderId is required' });
    const order = await orderModel.findById(orderId).lean();
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    return res.json({ success: true, order });
  } catch (error) {
    logError('order.get.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to load order' });
  }
};

// ── UPDATE STATUS (Admin, state-machine validated) ─────────────────────────────
const updateStatus = async (req, res) => {
  try {
    const { orderId, status } = req.validated?.body || req.body;
    if (!orderId || !status)
      return res.status(400).json({ success: false, message: 'orderId and status are required' });

    const order = await orderModel.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (order.status === status) return res.json({ success: true, message: 'Status unchanged' });

    if (!canTransitionStatus(order.status, status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status transition from ${order.status} to ${status}`,
      });
    }

    const actor = req.adminEmail || 'admin';
    let updatedOrder = null;

    if (status === 'Cancelled') {
      updatedOrder = await cancelAndRestockOrderOnce({
        orderId,
        allowedStatuses: ['Payment Pending', 'Order Placed', 'Packing', 'Refund Required'],
        by: actor,
        requireUnpaid: false,
      });
      if (!updatedOrder) {
        return res.status(409).json({ success: false, message: 'Order status changed concurrently' });
      }
    } else {
      updatedOrder = await orderModel.findOneAndUpdate(
        { _id: orderId, status: order.status },
        {
          $set: { status },
          $push: { statusHistory: buildStatusEntry(status, actor) },
        },
        { new: true },
      );
      if (!updatedOrder) {
        return res.status(409).json({ success: false, message: 'Order status changed concurrently' });
      }
    }

    logInfo('order.status.updated', { requestId: req.id, orderId, status, by: actor });

    enqueueTask(`order.status_email.${orderId}.${status}`, async () => {
      const user = await userModel.findById(updatedOrder.userId).select('email name').lean();
      if (user?.email) {
        await sendOrderStatusUpdate(user.email, user.name || 'Customer', orderId, status.toLowerCase());
        logInfo('order.status.email.sent', { orderId, status });
      }
    });

    return res.json({ success: true, message: 'Status Updated' });
  } catch (error) {
    logError('order.status.update.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to update status' });
  }
};

// ── STRIPE WEBHOOK ────────────────────────────────────────────────────────────
const stripeWebhook = async (req, res) => {
  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    logError('stripe.webhook.missing_secret');
    return res
      .status(500)
      .json({ success: false, message: 'Stripe webhook secret is not configured' });
  }

  const signature = req.headers['stripe-signature'];
  let event;

  try {
    event = getStripe().webhooks.constructEvent(req.body, signature, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (error) {
    logWarn('stripe.webhook.signature_failed', { message: error.message });
    return res.status(400).send(`Webhook Error: ${error.message}`);
  }

  try {
    const data = event.data.object;

    if (event.type === 'checkout.session.completed') {
      const orderId = data.metadata?.orderId;
      const order = orderId
        ? await orderModel.findById(orderId)
        : await orderModel.findOne({ paymentOrderId: data.id });

      if (!order) {
        logWarn('stripe.webhook.order_missing', { sessionId: data.id, orderId });
        return res.json({ received: true });
      }

      const result = await confirmOrderPaymentAtomically({
        order,
        paymentId: data.payment_intent || '',
        paymentOrderId: data.id,
        gateway: 'Stripe',
      });
      if (result.outcome === 'confirmed') {
        logInfo('stripe.webhook.paid', { orderId: order._id, sessionId: data.id });
      }
    }

    if (
      event.type === 'checkout.session.expired' ||
      event.type === 'checkout.session.async_payment_failed'
    ) {
      const orderId = data.metadata?.orderId;
      const order = orderId
        ? await orderModel.findById(orderId)
        : await orderModel.findOne({ paymentOrderId: data.id });

      if (order) {
        const cancelled = await cancelAndRestockOrderOnce({
          orderId: order._id,
          allowedStatuses: ['Payment Pending'],
          by: 'system',
        });
        if (cancelled) {
          logInfo('stripe.webhook.expired', { orderId: order._id, sessionId: data.id });
        }
      }
    }

    return res.json({ received: true });
  } catch (error) {
    logError('stripe.webhook.error', { message: error.message });
    return res.status(500).json({ success: false, message: 'Webhook processing failed' });
  }
};

// ── RAZORPAY WEBHOOK ──────────────────────────────────────────────────────────
const razorpayWebhook = async (req, res) => {
  if (!process.env.RAZORPAY_WEBHOOK_SECRET) {
    logError('razorpay.webhook.missing_secret');
    return res
      .status(500)
      .json({ success: false, message: 'Razorpay webhook secret is not configured' });
  }

  const signature = req.headers['x-razorpay-signature'];
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body));
  const expectedSignature = crypto
    .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(rawBody)
    .digest('hex');

  if (!timingSafeEqualHex(expectedSignature, signature)) {
    logWarn('razorpay.webhook.signature_failed');
    return res.status(400).json({ success: false, message: 'Invalid signature' });
  }

  try {
    const payload = JSON.parse(rawBody.toString());
    const event = payload.event;

    if (event === 'payment.captured' || event === 'order.paid') {
      const paymentEntity = payload?.payload?.payment?.entity;
      const orderEntity = payload?.payload?.order?.entity;
      const orderId = paymentEntity?.order_id || orderEntity?.id;
      const paymentId = paymentEntity?.id;

      let order = orderId ? await orderModel.findOne({ paymentOrderId: orderId }) : null;
      if (!order && orderId) {
        try {
          const rzpOrder = await getRazorpay().orders.fetch(orderId);
          if (rzpOrder?.receipt) order = await orderModel.findById(rzpOrder.receipt);
        } catch (e) {
          logWarn('razorpay.webhook.order_fetch_failed', { orderId, message: e.message });
        }
      }
      if (!order) {
        logWarn('razorpay.webhook.order_missing', { orderId });
        return res.json({ received: true });
      }

      const result = await confirmOrderPaymentAtomically({
        order,
        paymentId: paymentId || '',
        paymentOrderId: orderId || '',
        gateway: 'Razorpay',
      });
      if (result.outcome === 'confirmed') {
        logInfo('razorpay.webhook.paid', { orderId: order._id, razorpayOrderId: orderId });
      }
    }

    if (event === 'payment.failed') {
      const orderId = payload?.payload?.payment?.entity?.order_id;
      const order = orderId ? await orderModel.findOne({ paymentOrderId: orderId }) : null;
      if (order) {
        const cancelled = await cancelAndRestockOrderOnce({
          orderId: order._id,
          allowedStatuses: ['Payment Pending'],
          by: 'system',
        });
        if (cancelled) {
          logInfo('razorpay.webhook.failed', { orderId: order._id, razorpayOrderId: orderId });
        }
      }
    }

    return res.json({ received: true });
  } catch (error) {
    logError('razorpay.webhook.error', { message: error.message });
    return res.status(500).json({ success: false, message: 'Webhook processing failed' });
  }
};

export {
  placeOrder,
  placeOrderStripe,
  placeOrderRazorpay,
  allOrders,
  userOrders,
  getOrder,
  updateStatus,
  verifyStripe,
  verifyRazorpay,
  stripeWebhook,
  razorpayWebhook,
  autoCancelPendingOrders,
};
