import userModel from '../models/userModel.js';
import productModel from '../models/productModel.js';
import { logError, logInfo } from '../utils/logger.js';

// Add product to user wishlist atomically
const addToWishlist = async (req, res) => {
  try {
    const userId = req.userId;
    const { productId } = req.validated?.body || req.body;

    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });

    const productExists = await productModel.exists({ _id: productId, published: true });
    if (!productExists) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const userBefore = await userModel.findById(userId).select('wishlist').lean();
    if (!userBefore) return res.status(404).json({ success: false, message: 'User not found' });

    if ((userBefore.wishlist || []).includes(productId)) {
      return res.status(400).json({ success: false, message: 'Product already in wishlist' });
    }

    const updated = await userModel
      .findByIdAndUpdate(userId, { $addToSet: { wishlist: productId } }, { new: true })
      .select('wishlist')
      .lean();

    logInfo('wishlist.add', { requestId: req.id, userId, productId });
    return res.json({ success: true, message: 'Added to Wishlist', wishlist: updated?.wishlist || [] });
  } catch (error) {
    logError('wishlist.add.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to update wishlist' });
  }
};

// Remove product from user wishlist atomically
const removeFromWishlist = async (req, res) => {
  try {
    const userId = req.userId;
    const { productId } = req.validated?.body || req.body;

    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });

    const updated = await userModel
      .findByIdAndUpdate(userId, { $pull: { wishlist: productId } }, { new: true })
      .select('wishlist')
      .lean();

    if (!updated) return res.status(404).json({ success: false, message: 'User not found' });

    logInfo('wishlist.remove', { requestId: req.id, userId, productId });
    return res.json({
      success: true,
      message: 'Removed from Wishlist',
      wishlist: updated.wishlist || [],
    });
  } catch (error) {
    logError('wishlist.remove.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to update wishlist' });
  }
};

// Toggle product in/out of wishlist (persists BEFORE responding)
const toggleWishlist = async (req, res) => {
  try {
    const userId = req.userId;
    const { productId } = req.validated?.body || req.body;

    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });

    const userData = await userModel.findById(userId).select('wishlist').lean();
    if (!userData) return res.status(404).json({ success: false, message: 'User not found' });

    const currentlyWishlisted = (userData.wishlist || []).includes(productId);
    const updateOp = currentlyWishlisted
      ? { $pull: { wishlist: productId } }
      : { $addToSet: { wishlist: productId } };

    const updated = await userModel
      .findByIdAndUpdate(userId, updateOp, { new: true })
      .select('wishlist')
      .lean();

    const isWishlisted = !currentlyWishlisted;
    logInfo(isWishlisted ? 'wishlist.add' : 'wishlist.remove', {
      requestId: req.id,
      userId,
      productId,
    });

    return res.json({
      success: true,
      message: isWishlisted ? 'Added to Wishlist' : 'Removed from Wishlist',
      wishlist: updated?.wishlist || [],
      isWishlisted,
    });
  } catch (error) {
    logError('wishlist.toggle.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to update wishlist' });
  }
};

// Get user wishlist
const getUserWishlist = async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ success: false, message: 'Not authorized' });

    const userData = await userModel.findById(userId).select('wishlist').lean();
    if (!userData) return res.status(404).json({ success: false, message: 'User not found' });

    const wishlist = userData.wishlist || [];
    logInfo('wishlist.get', { requestId: req.id, userId });
    return res.json({ success: true, wishlist });
  } catch (error) {
    logError('wishlist.get.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to load wishlist' });
  }
};

export { addToWishlist, removeFromWishlist, toggleWishlist, getUserWishlist };
