import mongoose, { Schema, type Model } from "mongoose";

const wishlistSchema = new Schema(
  { customerId: { type: String, required: true, index: true }, productId: { type: Schema.Types.ObjectId, ref: "Product", required: true } },
  { timestamps: true, versionKey: false },
);
wishlistSchema.index({ customerId: 1, productId: 1 }, { unique: true });

const couponSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    type: { type: String, enum: ["percentage", "fixed"], required: true },
    value: { type: Number, required: true, min: 0 },
    minSubtotal: { type: Number, default: 0, min: 0 },
    expiresAt: { type: Date, default: null },
    usageLimit: { type: Number, default: null, min: 1 },
    usedCount: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, versionKey: false },
);

const reviewSchema = new Schema(
  {
    customerId: { type: String, required: true, index: true },
    customerName: { type: String, required: true, trim: true },
    productId: { type: Schema.Types.ObjectId, ref: "Product", required: true, index: true },
    orderId: { type: Schema.Types.ObjectId, ref: "Order", required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, required: true, trim: true, maxlength: 1000 },
  },
  { timestamps: true, versionKey: false },
);
reviewSchema.index({ customerId: 1, productId: 1, orderId: 1 }, { unique: true });

export const Wishlist = (mongoose.models.Wishlist as Model<any>) ?? mongoose.model("Wishlist", wishlistSchema);
export const Coupon = (mongoose.models.Coupon as Model<any>) ?? mongoose.model("Coupon", couponSchema);
export const Review = (mongoose.models.Review as Model<any>) ?? mongoose.model("Review", reviewSchema);
