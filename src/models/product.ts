import mongoose, { Schema, type Model, type Types } from "mongoose";

export const PRODUCT_CATEGORIES = [
  "Fresh Vegetables",
  "Seasonal Fruits",
  "Dairy & Eggs",
  "Bakery & Breads",
  "Rice, Grains & Pulses",
  "Snacks & Pantry",
  "Beverages & Juices",
  "Oils, Sauces & Spreads",
] as const;

const productSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, trim: true, lowercase: true },
    description: { type: String, required: true, trim: true },
    category: { type: String, required: true, trim: true, index: true },
    unit: { type: String, required: true, trim: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", index: true },
    storeName: { type: String, required: true, trim: true },
    storeAddress: { type: String, default: "", trim: true },
    image: { type: String, required: true, trim: true },
    regularPrice: { type: Number, required: true, min: 0 },
    discountPercent: { type: Number, default: 0, min: 0, max: 90 },
    stock: { type: Number, default: 0, min: 0 },
    isFeatured: { type: Boolean, default: false, index: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

export type ProductLean = {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  description: string;
  category: string;
  unit: string;
  storeId?: Types.ObjectId;
  storeName: string;
  storeAddress?: string;
  image: string;
  regularPrice: number;
  discountPercent: number;
  stock: number;
  isFeatured: boolean;
  isActive: boolean;
  createdAt?: Date;
  updatedAt?: Date;
};

export const Product: Model<ProductLean> =
  (mongoose.models.Product as Model<ProductLean> | undefined) ??
  mongoose.model<ProductLean>("Product", productSchema);

export type SerializedProduct = {
  id: string;
  name: string;
  slug: string;
  description: string;
  category: string;
  unit: string;
  store: {
    name: string;
    address: string;
  };
  storeName: string;
  image: string;
  regularPrice: number;
  discountPercent: number;
  discountedPrice: number;
  hasDiscount: boolean;
  stock: number;
  inStock: boolean;
  isFeatured: boolean;
  createdAt: string | null;
};

export function calculateDiscountedPrice(regularPrice: number, discountPercent: number): number {
  if (!discountPercent || discountPercent <= 0) return regularPrice;
  return Math.round((regularPrice * (100 - discountPercent)) / 100);
}

export function serializeProduct(product: ProductLean): SerializedProduct {
  const discountPercent = product.discountPercent ?? 0;
  const discountedPrice = calculateDiscountedPrice(product.regularPrice, discountPercent);

  return {
    id: String(product._id),
    name: product.name,
    slug: product.slug,
    description: product.description,
    category: product.category,
    unit: product.unit,
    store: {
      name: product.storeName,
      address: product.storeAddress ?? "",
    },
    storeName: product.storeName,
    image: product.image,
    regularPrice: product.regularPrice,
    discountPercent,
    discountedPrice,
    hasDiscount: discountPercent > 0,
    stock: product.stock,
    inStock: product.stock > 0,
    isFeatured: Boolean(product.isFeatured),
    createdAt: product.createdAt ? new Date(product.createdAt).toISOString() : null,
  };
}
