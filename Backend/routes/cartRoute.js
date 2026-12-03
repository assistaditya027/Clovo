import express from 'express';
import { addToCart, updateCart, getUserCart } from '../controllers/cartController.js';
import authUser from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { cartAddSchema, cartUpdateSchema } from '../validation/schemas.js';

const cartRouter = express.Router();

cartRouter.post('/get', authUser, getUserCart);
cartRouter.post('/add', authUser, validate({ body: cartAddSchema }), addToCart);
cartRouter.post('/update', authUser, validate({ body: cartUpdateSchema }), updateCart);

export default cartRouter;
