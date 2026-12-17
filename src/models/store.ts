import mongoose, { Schema, type Model, type Types } from "mongoose";

const storeSchema = new Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    address: { type: String, default: "", trim: true },
    managerId: { type: String, default: null, index: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

export type StoreLean = {
  _id: Types.ObjectId;
  name: string;
  address: string;
  managerId: string | null;
  isActive: boolean;
  createdAt?: Date;
  updatedAt?: Date;
};

export const Store: Model<StoreLean> =
  (mongoose.models.Store as Model<StoreLean> | undefined) ??
  mongoose.model<StoreLean>("Store", storeSchema);
