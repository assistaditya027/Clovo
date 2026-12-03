import crypto from 'crypto';
import productModel from '../models/productModel.js';
import { isVerifiedAdmin } from '../middleware/adminAuth.js';
import { uploadBufferToCloudinary } from '../utils/cloudinaryUpload.js';
import {
  bumpProductCacheVersion,
  cacheStore,
  getProductCacheVersion,
} from '../config/cache.js';
import { logError } from '../utils/logger.js';

const PRODUCT_LIST_CACHE_TTL = Number(process.env.PRODUCT_LIST_CACHE_TTL) || 300;
const PRODUCT_SINGLE_CACHE_TTL = Number(process.env.PRODUCT_SINGLE_CACHE_TTL) || 600;

const LIST_PRODUCT_FIELDS =
  'name description image price comparePrice category subCategory sizes tags bestSeller featured published sku stock metaTitle metaDesc date';

const parseBool = (v) => v === true || v === 'true';
const parseJSON = (v, fallback = []) => {
  if (Array.isArray(v)) return v;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
};
const parseNum = (v, fallback = null) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const parseStock = (v) => {
  if (v === undefined || v === null || v === '') return {};
  if (typeof v === 'object' && !Array.isArray(v)) return v;
  try {
    const parsed = JSON.parse(v);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed;
    return {};
  } catch {
    return {};
  }
};

const addProducts = async (req, res) => {
  try {
    const {
      name,
      description,
      price,
      comparePrice,
      category,
      subCategory,
      sizes,
      tags,
      bestSeller,
      featured,
      published,
      sku,
      stock,
      metaTitle,
      metaDesc,
    } = req.body;

    const rawImages = ['image1', 'image2', 'image3', 'image4']
      .map((key) => req.files?.[key]?.[0])
      .filter(Boolean);

    if (!rawImages.length) {
      return res.status(400).json({ success: false, message: 'At least one image is required' });
    }

    const imagesUrl = await Promise.all(
      rawImages.map((item) => uploadBufferToCloudinary(item.buffer, 'forever/products')),
    );

    const productData = {
      name: name?.trim(),
      description: description?.trim(),
      price: parseNum(price, 0),
      comparePrice: comparePrice ? parseNum(comparePrice) : null,
      category,
      subCategory,
      sizes: parseJSON(sizes, []),
      tags: parseJSON(tags, []),
      bestSeller: parseBool(bestSeller),
      featured: parseBool(featured),
      published: parseBool(published),
      sku: sku?.trim() || '',
      stock: parseStock(stock),
      metaTitle: metaTitle?.trim() || name?.trim() || '',
      metaDesc: metaDesc?.trim() || description?.trim().slice(0, 160) || '',
      image: imagesUrl,
      date: Date.now(),
    };

    const product = new productModel(productData);
    await product.save();
    await bumpProductCacheVersion();

    return res.status(201).json({ success: true, message: 'Product added successfully', product });
  } catch (error) {
    if (error?.name === 'ValidationError') {
      return res.status(400).json({ success: false, message: error.message });
    }
    logError('product.add.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to add product' });
  }
};

const updateProduct = async (req, res) => {
  try {
    const id = req.params?.id || req.body?.id;
    const body = req.body || {};

    if (!id) {
      return res.status(400).json({ success: false, message: 'Product ID missing' });
    }

    const existingProduct = await productModel.findById(id).select('_id').lean();
    if (!existingProduct) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    let newImageUrls = [];
    if (req.files && Object.keys(req.files).length) {
      const rawImages = ['image1', 'image2', 'image3', 'image4']
        .map((key) => req.files?.[key]?.[0])
        .filter(Boolean);

      newImageUrls = await Promise.all(
        rawImages.map((item) => uploadBufferToCloudinary(item.buffer, 'forever/products')),
      );
    }

    const updateData = {
      ...(body.name !== undefined && { name: String(body.name).trim() }),
      ...(body.description !== undefined && { description: String(body.description).trim() }),
      ...(body.price !== undefined && { price: parseNum(body.price) }),
      ...(body.comparePrice !== undefined && { comparePrice: parseNum(body.comparePrice) }),
      ...(body.category !== undefined && { category: body.category }),
      ...(body.subCategory !== undefined && { subCategory: body.subCategory }),
      ...(body.sizes !== undefined && { sizes: parseJSON(body.sizes) }),
      ...(body.tags !== undefined && { tags: parseJSON(body.tags) }),
      ...(body.sku !== undefined && { sku: String(body.sku).trim() }),
      ...(body.stock !== undefined && { stock: parseStock(body.stock) }),
      ...(body.bestSeller !== undefined && { bestSeller: parseBool(body.bestSeller) }),
      ...(body.featured !== undefined && { featured: parseBool(body.featured) }),
      ...(body.published !== undefined && { published: parseBool(body.published) }),
      ...(body.metaTitle !== undefined && { metaTitle: String(body.metaTitle).trim() }),
      ...(body.metaDesc !== undefined && { metaDesc: String(body.metaDesc).trim() }),
      ...(newImageUrls.length && { image: newImageUrls }),
    };

    const product = await productModel.findByIdAndUpdate(id, updateData, {
      new: true,
      runValidators: true,
    });
    await bumpProductCacheVersion();

    return res.json({ success: true, message: 'Product updated', product });
  } catch (error) {
    if (error?.name === 'ValidationError') {
      return res.status(400).json({ success: false, message: error.message });
    }
    logError('product.update.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to update product' });
  }
};

const listProducts = async (req, res) => {
  try {
    const queryParams = req.validated?.query || req.query;
    const {
      category,
      subCategory,
      published,
      bestSeller,
      featured,
      minPrice,
      maxPrice,
      search,
      sortBy = 'date',
      order = 'desc',
      page = 1,
      limit = 20,
    } = queryParams;

    const admin = await isVerifiedAdmin(req);

    const limitNum = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const pageNum = Math.max(Number(page) || 1, 1);
    const sortMap = { price: 'price', date: 'date', name: 'name' };
    const sortField = sortMap[sortBy] || 'date';
    const sortOrder = order === 'asc' ? 1 : -1;

    let cacheKey = null;
    if (!admin) {
      const version = await getProductCacheVersion();
      const keyPayload = JSON.stringify({
        category: category || '',
        subCategory: subCategory || '',
        bestSeller: bestSeller || '',
        featured: featured || '',
        minPrice: minPrice ?? '',
        maxPrice: maxPrice ?? '',
        search: search || '',
        sortField,
        sortOrder,
        pageNum,
        limitNum,
      });
      const hash = crypto.createHash('sha1').update(keyPayload).digest('hex');
      cacheKey = `products:list:v${version}:${hash}`;
      const cached = await cacheStore.getJson(cacheKey);
      if (cached) {
        res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
        res.set('X-Cache', 'HIT');
        return res.json({ success: true, ...cached });
      }
    }

    const filter = {};

    // Never expose unpublished products unless the caller is a verified admin
    if (!admin) {
      filter.published = true;
    } else if (published !== undefined) {
      filter.published = published === 'true';
    }

    if (category) filter.category = String(category);
    if (subCategory) filter.subCategory = String(subCategory);
    if (bestSeller !== undefined) filter.bestSeller = bestSeller === 'true';
    if (featured !== undefined) filter.featured = featured === 'true';

    if (minPrice !== undefined || maxPrice !== undefined) {
      filter.price = {};
      if (minPrice !== undefined) filter.price.$gte = Number(minPrice);
      if (maxPrice !== undefined) filter.price.$lte = Number(maxPrice);
    }

    if (search) filter.$text = { $search: String(search) };

    const skip = (pageNum - 1) * limitNum;

    const [total, products] = await Promise.all([
      productModel.countDocuments(filter),
      productModel
        .find(filter)
        .select(LIST_PRODUCT_FIELDS)
        .sort({ [sortField]: sortOrder })
        .skip(skip)
        .limit(limitNum)
        .lean(),
    ]);

    const responsePayload = {
      products,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
      },
    };

    if (!admin) {
      if (cacheKey) await cacheStore.setJson(cacheKey, responsePayload, PRODUCT_LIST_CACHE_TTL);
      res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
      res.set('X-Cache', 'MISS');
    } else {
      res.set('Cache-Control', 'private, no-store');
    }

    return res.json({
      success: true,
      ...responsePayload,
    });
  } catch (error) {
    logError('product.list.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to load products' });
  }
};

const removeProducts = async (req, res) => {
  try {
    const id = req.params.id || req.body?.id;
    if (!id) {
      return res.status(400).json({ success: false, message: 'Product ID missing' });
    }

    const product = await productModel.findByIdAndDelete(id);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }
    await bumpProductCacheVersion();

    return res.json({ success: true, message: 'Product removed' });
  } catch (error) {
    logError('product.remove.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to remove product' });
  }
};

const singleProduct = async (req, res) => {
  try {
    const id = req.params?.id || req.body?.id;
    if (!id) {
      return res.status(400).json({ success: false, message: 'Product ID missing' });
    }

    const admin = await isVerifiedAdmin(req);
    let cacheKey = null;
    if (!admin) {
      const version = await getProductCacheVersion();
      cacheKey = `products:item:v${version}:${id}`;
      const cached = await cacheStore.getJson(cacheKey);
      if (cached) {
        res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
        res.set('X-Cache', 'HIT');
        return res.json({ success: true, product: cached });
      }
    }

    const product = await productModel.findById(id).select(LIST_PRODUCT_FIELDS).lean();

    if (!product || (!product.published && !admin)) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    if (!admin && cacheKey) {
      await cacheStore.setJson(cacheKey, product, PRODUCT_SINGLE_CACHE_TTL);
      res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
      res.set('X-Cache', 'MISS');
    }

    return res.json({ success: true, product });
  } catch (error) {
    logError('product.single.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to load product' });
  }
};

const toggleFlag = async (req, res) => {
  try {
    const { id, field } = req.validated?.body || req.body;
    const allowed = ['published', 'bestSeller', 'featured'];

    if (!id) return res.status(400).json({ success: false, message: 'Product ID missing' });
    if (!allowed.includes(field))
      return res.status(400).json({ success: false, message: 'Invalid field' });

    const product = await productModel.findById(id);
    if (!product) return res.status(404).json({ success: false, message: 'Product not found' });

    product[field] = !product[field];
    await product.save();
    await bumpProductCacheVersion();

    return res.json({ success: true, message: `${field} toggled`, value: product[field] });
  } catch (error) {
    logError('product.toggle.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to update product flag' });
  }
};

const getDashboardStats = async (req, res) => {
  try {
    const [total, published, drafts, featured, bestSellers, byCategory, recentProducts] =
      await Promise.all([
        productModel.countDocuments(),
        productModel.countDocuments({ published: true }),
        productModel.countDocuments({ published: false }),
        productModel.countDocuments({ featured: true }),
        productModel.countDocuments({ bestSeller: true }),
        productModel.aggregate([{ $group: { _id: '$category', count: { $sum: 1 } } }]),
        productModel
          .find()
          .sort({ date: -1 })
          .limit(5)
          .select('name price image published stock date')
          .lean(),
      ]);

    return res.json({
      success: true,
      stats: { total, published, drafts, featured, bestSellers },
      byCategory,
      recentProducts,
    });
  } catch (error) {
    logError('product.stats.error', { requestId: req.id, message: error.message });
    return res.status(500).json({ success: false, message: 'Failed to load dashboard stats' });
  }
};

export {
  addProducts,
  updateProduct,
  removeProducts,
  listProducts,
  singleProduct,
  toggleFlag,
  getDashboardStats,
};
