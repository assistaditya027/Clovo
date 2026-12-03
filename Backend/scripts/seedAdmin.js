import 'dotenv/config';
import bcrypt from 'bcrypt';
import connectDB from '../config/mongodb.js';
import userModel from '../models/userModel.js';
import mongoose from 'mongoose';

const seedAdmin = async () => {
  const email = String(process.env.ADMIN_EMAIL || '')
    .trim()
    .toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD || '');

  if (!email || !password) {
    console.error('ADMIN_EMAIL and ADMIN_PASSWORD must be set in .env');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('ADMIN_PASSWORD must be at least 8 characters');
    process.exit(1);
  }

  await connectDB();

  const salt = await bcrypt.genSalt(12);
  const hashedPassword = await bcrypt.hash(password, salt);

  const existing = await userModel.findOne({ email });
  if (existing) {
    existing.role = 'admin';
    existing.password = hashedPassword;
    existing.emailVerified = true;
    existing.tokenVersion = (existing.tokenVersion || 0) + 1;
    await existing.save();
    console.log(`✓ Updated existing admin account: ${email}`);
  } else {
    await userModel.create({
      name: 'Admin',
      email,
      password: hashedPassword,
      role: 'admin',
      emailVerified: true,
    });
    console.log(`✓ Created admin account: ${email}`);
  }

  await mongoose.disconnect();
};

seedAdmin().catch((err) => {
  console.error('[seedAdmin]', err.message);
  process.exit(1);
});
