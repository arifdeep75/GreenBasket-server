import mongoose, { Schema, type Model, type Types } from "mongoose";
import { PRODUCT_CATEGORIES } from "./product.js";

const categorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    key: { type: String, required: true, unique: true, trim: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

export type CategoryLean = {
  _id: Types.ObjectId;
  name: string;
  key: string;
  isActive: boolean;
  createdAt?: Date;
  updatedAt?: Date;
};

export const Category: Model<CategoryLean> =
  (mongoose.models.Category as Model<CategoryLean> | undefined) ??
  mongoose.model<CategoryLean>("Category", categorySchema);

export function categoryKey(name: string): string {
  return name.normalize("NFKC").trim().toLocaleLowerCase("en-US");
}

export async function ensureDefaultCategories(): Promise<void> {
  await Category.bulkWrite(
    PRODUCT_CATEGORIES.map((name) => ({
      updateOne: {
        filter: { key: categoryKey(name) },
        update: { $setOnInsert: { name, key: categoryKey(name), isActive: true } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
}
