import userModel from '../models/userModel.js';
import productModel from '../models/productModel.js';
import { logError, logInfo } from '../utils/logger.js';

// Add products to user cart atomically (avoids read-modify-write lost updates)
const addToCart = async (req, res) => {
  try {
    const userId = req.userId;
    const { itemId, size } = req.validated?.body || req.body;

    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });

    const productExists = await productModel.exists({ _id: itemId, published: true });
    if (!productExists) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const updated = await userModel
      .findByIdAndUpdate(
        userId,
        { $inc: { [`cartData.${itemId}.${size}`]: 1 } },
        { new: true },
      )
      .select('_id');

    if (!updated) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    logInfo('cart.add', { requestId: req.id, userId, itemId, size });
    return res.json({ success: true, message: 'Added To Cart' });
  } catch (error) {
    logError('cart.add.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to update cart' });
  }
};

// Update user cart atomically
const updateCart = async (req, res) => {
  try {
    const userId = req.userId;
    const { itemId, size, quantity } = req.validated?.body || req.body;

    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });

    const updateOp =
      quantity === 0
        ? { $unset: { [`cartData.${itemId}.${size}`]: '' } }
        : { $set: { [`cartData.${itemId}.${size}`]: quantity } };

    const updated = await userModel.findByIdAndUpdate(userId, updateOp, { new: true }).select('_id');
    if (!updated) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    logInfo('cart.update', { requestId: req.id, userId, itemId, size, quantity });
    return res.json({ success: true, message: 'Cart Updated' });
  } catch (error) {
    logError('cart.update.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to update cart' });
  }
};

// Get user cart data
const getUserCart = async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });

    const userData = await userModel.findById(userId).select('cartData').lean();
    if (!userData) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const cartData = userData.cartData || {};
    logInfo('cart.get', { requestId: req.id, userId });
    return res.json({ success: true, cartData });
  } catch (error) {
    logError('cart.get.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to load cart' });
  }
};

export { addToCart, updateCart, getUserCart };
