import { v2 as cloudinary } from 'cloudinary';

/**
 * Streams an in-memory image buffer directly to Cloudinary without touching local disk.
 */
export const uploadBufferToCloudinary = (buffer, folder = 'forever/products') =>
  new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { resource_type: 'image', folder },
      (error, result) => {
        if (error) return reject(error);
        return resolve(result.secure_url);
      },
    );
    stream.end(buffer);
  });
