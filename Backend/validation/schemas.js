import { z } from 'zod';

const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

export const objectIdSchema = z
  .string({ required_error: 'ID is required' })
  .trim()
  .regex(OBJECT_ID_REGEX, 'Invalid ID format');

const emailSchema = z
  .string({ required_error: 'Email is required' })
  .trim()
  .toLowerCase()
  .email('Please enter a valid email')
  .max(254, 'Email is too long');

const passwordSchema = z
  .string({ required_error: 'Password is required' })
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

const sizeSchema = z.enum(['XS', 'S', 'M', 'L', 'XL', 'XXL'], {
  errorMap: () => ({ message: 'Invalid size' }),
});

// ── Auth & User ───────────────────────────────────────────────────────────────
export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email: emailSchema,
  password: passwordSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string({ required_error: 'Password is required' }).min(1, 'Password is required').max(128),
});

export const updateProfileSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email: emailSchema,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
  newPassword: passwordSchema,
});

export const forgotPasswordSchema = z.object({
  email: emailSchema,
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(16, 'Invalid reset token').max(256),
  email: emailSchema,
  newPassword: passwordSchema,
});

export const oauthExchangeSchema = z.object({
  code: z.string().trim().min(16, 'Invalid OAuth code').max(256),
});

// ── Products ──────────────────────────────────────────────────────────────────
export const listProductsQuerySchema = z.object({
  category: z.enum(['Men', 'Women', 'Kids']).optional(),
  subCategory: z.enum(['Topwear', 'Bottomwear', 'Winterwear']).optional(),
  published: z.enum(['true', 'false']).optional(),
  bestSeller: z.enum(['true', 'false']).optional(),
  featured: z.enum(['true', 'false']).optional(),
  minPrice: z.coerce.number().min(0).max(10_000_000).optional(),
  maxPrice: z.coerce.number().min(0).max(10_000_000).optional(),
  search: z.string().trim().max(120).optional(),
  sortBy: z.enum(['price', 'date', 'name']).default('date'),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const productIdParamSchema = z.object({
  id: objectIdSchema,
});

export const toggleFlagSchema = z.object({
  id: objectIdSchema,
  field: z.enum(['published', 'bestSeller', 'featured']),
});

// ── Cart & Wishlist ───────────────────────────────────────────────────────────
export const cartAddSchema = z.object({
  itemId: objectIdSchema,
  size: sizeSchema,
});

export const cartUpdateSchema = z.object({
  itemId: objectIdSchema,
  size: sizeSchema,
  quantity: z.coerce.number().int().min(0).max(99),
});

export const wishlistItemSchema = z.object({
  productId: objectIdSchema,
});

// ── Newsletter ────────────────────────────────────────────────────────────────
export const newsletterSubscribeSchema = z.object({
  email: emailSchema,
});

export const newsletterUnsubscribeSchema = z.object({
  email: emailSchema,
  sig: z.string().trim().max(128).optional(),
});

// ── Orders ────────────────────────────────────────────────────────────────────
const orderAddressSchema = z.object({
  firstName: z.string().trim().min(2, 'First name must be at least 2 characters').max(60),
  lastName: z.string().trim().min(2, 'Last name must be at least 2 characters').max(60),
  email: emailSchema,
  street: z.string().trim().min(3, 'Street address is too short').max(200),
  city: z.string().trim().min(2, 'City is required').max(80),
  state: z.string().trim().min(2, 'State is required').max(80),
  country: z.string().trim().min(2, 'Country is required').max(80),
  zipcode: z.preprocess(
    (v) => String(v ?? '').trim(),
    z.string().regex(/^\d{5,10}$/, 'Zip code must be 5 to 10 digits'),
  ),
  phone: z.preprocess(
    (v) => String(v ?? '').trim(),
    z.string().regex(/^\d{10,15}$/, 'Phone number must be 10 to 15 digits'),
  ),
});

const orderItemSchema = z
  .object({
    _id: objectIdSchema.optional(),
    productId: objectIdSchema.optional(),
    size: sizeSchema,
    quantity: z.coerce.number().int().min(1).max(50),
  })
  .refine((item) => Boolean(item._id || item.productId), {
    message: 'Each item must include productId or _id',
  });

export const placeOrderSchema = z.object({
  items: z.array(orderItemSchema).min(1, 'At least one item is required').max(50),
  address: orderAddressSchema,
  idempotencyKey: z.string().trim().max(128).optional(),
});

export const verifyStripeSchema = z.object({
  orderId: objectIdSchema,
  success: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
});

export const verifyRazorpaySchema = z.object({
  orderId: objectIdSchema.optional(),
  razorpay_order_id: z.string().trim().min(1).max(128),
  razorpay_payment_id: z.string().trim().min(1).max(128),
  razorpay_signature: z.string().trim().min(1).max(256),
});

export const updateOrderStatusSchema = z.object({
  orderId: objectIdSchema,
  status: z.enum([
    'Payment Pending',
    'Order Placed',
    'Packing',
    'Shipped',
    'Out for delivery',
    'Delivered',
    'Cancelled',
    'Refund Required',
  ]),
});
