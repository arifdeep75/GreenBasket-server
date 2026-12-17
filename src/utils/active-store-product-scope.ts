import type { QueryFilter } from "mongoose";
import { Store } from "../models/store.js";
import type { ProductLean } from "../models/product.js";

export async function getActiveStoreProductScope(): Promise<QueryFilter<ProductLean>> {
  const stores = await Store.find({ isActive: true }).select("_id name").lean();
  const storeIds = stores.map((store) => store._id);
  const storeNames = stores.map((store) => store.name);

  return {
    $or: [
      { storeId: { $in: storeIds } },
      { storeId: { $exists: false }, storeName: { $in: storeNames } },
    ],
  };
}
