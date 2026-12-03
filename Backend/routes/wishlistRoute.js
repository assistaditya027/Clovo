import express from 'express';
import {
  addToWishlist,
  removeFromWishlist,
  toggleWishlist,
  getUserWishlist,
} from '../controllers/wishlistController.js';
import authUser from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { wishlistItemSchema } from '../validation/schemas.js';

const wishlistRouter = express.Router();

wishlistRouter.post('/get', authUser, getUserWishlist);
wishlistRouter.post('/add', authUser, validate({ body: wishlistItemSchema }), addToWishlist);
wishlistRouter.post('/remove', authUser, validate({ body: wishlistItemSchema }), removeFromWishlist);
wishlistRouter.post('/toggle', authUser, validate({ body: wishlistItemSchema }), toggleWishlist);

export default wishlistRouter;
