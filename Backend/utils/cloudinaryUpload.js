import { v2 as cloudinary } from 'cloudinary';

/**
 * Streams an in-memory image buffer directly to Cloudinary without touching local disk,
 * capping dimensions to keep origin assets lightweight.
 */
export const uploadBufferToCloudinary = (buffer, folder = 'forever/products') =>
  new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: 'image',
        folder,
        transformation: [{ width: 1600, height: 2000, crop: 'limit' }],
      },
      (error, result) => {
        if (error) return reject(error);
        return resolve(result.secure_url);
      },
    );
    stream.end(buffer);
  });
