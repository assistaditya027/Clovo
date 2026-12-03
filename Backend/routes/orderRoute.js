import express from 'express';
import {
  placeOrder,
  placeOrderStripe,
  placeOrderRazorpay,
  allOrders,
  userOrders,
  getOrder,
  updateStatus,
  verifyStripe,
  verifyRazorpay,
} from '../controllers/orderController.js';
import adminAuth from '../middleware/adminAuth.js';
import authUser from '../middleware/auth.js';
import { orderLimiter } from '../middleware/security.js';
import { validate } from '../middleware/validate.js';
import {
  placeOrderSchema,
  verifyStripeSchema,
  verifyRazorpaySchema,
  updateOrderStatusSchema,
  objectIdSchema,
} from '../validation/schemas.js';
import { z } from 'zod';

const orderRouter = express.Router();

const orderIdParamSchema = z.object({ orderId: objectIdSchema });

// Admin
orderRouter.post('/list', adminAuth, allOrders);
orderRouter.post('/single', adminAuth, getOrder);
orderRouter.get('/single/:orderId', adminAuth, validate({ params: orderIdParamSchema }), getOrder);
orderRouter.get('/single', adminAuth, getOrder);
orderRouter.post(
  '/status',
  adminAuth,
  validate({ body: updateOrderStatusSchema }),
  updateStatus,
);

// Place orders
orderRouter.post('/place', authUser, orderLimiter, validate({ body: placeOrderSchema }), placeOrder);
orderRouter.post(
  '/stripe',
  authUser,
  orderLimiter,
  validate({ body: placeOrderSchema }),
  placeOrderStripe,
);
orderRouter.post(
  '/razorpay',
  authUser,
  orderLimiter,
  validate({ body: placeOrderSchema }),
  placeOrderRazorpay,
);

// User orders
orderRouter.post('/userorders', authUser, userOrders);

// Verify
orderRouter.post(
  '/verifyStripe',
  authUser,
  orderLimiter,
  validate({ body: verifyStripeSchema }),
  verifyStripe,
);
orderRouter.post(
  '/verifyRazorpay',
  authUser,
  orderLimiter,
  validate({ body: verifyRazorpaySchema }),
  verifyRazorpay,
);

export default orderRouter;
