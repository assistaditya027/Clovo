import express from 'express';
import {
  addProducts,
  updateProduct,
  removeProducts,
  listProducts,
  singleProduct,
  toggleFlag,
  getDashboardStats,
} from '../controllers/productController.js';
import upload, { validateImageMagicBytes } from '../middleware/multer.js';
import adminAuth from '../middleware/adminAuth.js';
import { validate } from '../middleware/validate.js';
import {
  listProductsQuerySchema,
  productIdParamSchema,
  toggleFlagSchema,
} from '../validation/schemas.js';

const productRouter = express.Router();

const imageUpload = upload.fields([
  { name: 'image1', maxCount: 1 },
  { name: 'image2', maxCount: 1 },
  { name: 'image3', maxCount: 1 },
  { name: 'image4', maxCount: 1 },
]);

// ───── Admin static routes (must come before /:id) ─────
productRouter.get('/stats', adminAuth, getDashboardStats);
productRouter.post('/add', adminAuth, imageUpload, validateImageMagicBytes, addProducts);
productRouter.put(
  '/update/:id',
  adminAuth,
  validate({ params: productIdParamSchema }),
  imageUpload,
  validateImageMagicBytes,
  updateProduct,
);
productRouter.delete(
  '/remove/:id',
  adminAuth,
  validate({ params: productIdParamSchema }),
  removeProducts,
);
productRouter.patch('/toggle', adminAuth, validate({ body: toggleFlagSchema }), toggleFlag);

// ───── Public routes (customer side) ─────
productRouter.get('/list', validate({ query: listProductsQuerySchema }), listProducts);
productRouter.get('/:id', validate({ params: productIdParamSchema }), singleProduct);

export default productRouter;
