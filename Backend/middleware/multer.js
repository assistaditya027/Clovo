import multer from 'multer';
import { fileTypeFromBuffer } from 'file-type';

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_SIZE_MB = 5;

const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  const mime = file.mimetype === 'image/jpg' ? 'image/jpeg' : file.mimetype;
  if (ALLOWED_TYPES.has(mime)) {
    cb(null, true);
  } else {
    cb(new Error(`Unsupported file type: ${file.mimetype}. Allowed: JPG, PNG, WEBP`), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_SIZE_MB * 1024 * 1024,
    files: 4,
  },
});

/**
 * Verifies real image magic bytes (prevents spoofed Content-Type / filename extensions).
 */
export const validateImageMagicBytes = async (req, res, next) => {
  try {
    const files = Object.values(req.files || {}).flat();
    for (const file of files) {
      if (!file?.buffer) {
        return res.status(400).json({ success: false, message: 'Invalid upload buffer' });
      }
      const detected = await fileTypeFromBuffer(file.buffer);
      if (!detected || !ALLOWED_TYPES.has(detected.mime)) {
        return res.status(400).json({
          success: false,
          message: `Unsupported file content for ${file.fieldname}. Allowed: JPG, PNG, WEBP`,
        });
      }
    }
    return next();
  } catch (error) {
    return next(error);
  }
};

export default upload;
