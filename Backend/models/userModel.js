import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    password: {
      type: String,
      required: true,
    },
    role: {
      type: String,
      enum: ['customer', 'admin'],
      default: 'customer',
    },
    tokenVersion: {
      type: Number,
      default: 0,
    },
    emailVerified: {
      type: Boolean,
      default: false,
    },
    avatar: {
      type: String,
      default: '',
    },
    oauth: {
      googleId: { type: String, default: '' },
      githubId: { type: String, default: '' },
      lastLoginProvider: { type: String, default: '' },
    },
    resetPasswordToken: {
      type: String,
      default: '',
    },
    resetPasswordExpires: {
      type: Date,
      default: null,
    },
    cartData: {
      type: Object,
      default: {},
    },
    wishlist: {
      type: Array,
      default: [],
    },
  },
  { minimize: false, timestamps: true },
);

const userModel = mongoose.models.user || mongoose.model('user', userSchema);

export default userModel;
