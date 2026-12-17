import mongoose, { Schema, type Model, type Types } from "mongoose";

export const MAX_CART_ITEM_QUANTITY = 20;

const cartItemSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: "Product", required: true },
    quantity: { type: Number, required: true, min: 1, max: MAX_CART_ITEM_QUANTITY },
  },
  { _id: false },
);

const cartSchema = new Schema(
  {
    customerId: { type: String, required: true, unique: true, index: true },
    items: { type: [cartItemSchema], default: [] },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

export type CartItemLean = {
  productId: Types.ObjectId;
  quantity: number;
};

export type CartLean = {
  _id: Types.ObjectId;
  customerId: string;
  items: CartItemLean[];
  createdAt?: Date;
  updatedAt?: Date;
};

export const Cart: Model<CartLean> =
  (mongoose.models.Cart as Model<CartLean> | undefined) ??
  mongoose.model<CartLean>("Cart", cartSchema);
