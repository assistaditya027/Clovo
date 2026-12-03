import mongoose from 'mongoose';
import { logInfo } from '../utils/logger.js';

const connectDB = async () => {
  mongoose.connection.on('connected', () => {
    logInfo('mongodb.connected');
  });

  await mongoose.connect(process.env.MONGODB_URI, {
    maxPoolSize: Number(process.env.MONGO_MAX_POOL_SIZE) || 20,
    minPoolSize: Number(process.env.MONGO_MIN_POOL_SIZE) || 2,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 45000,
  });
};

export const disconnectDB = async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logInfo('mongodb.disconnected');
  }
};

export default connectDB;
