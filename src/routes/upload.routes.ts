import { ObjectId } from "mongodb";
import { Router } from "express";
import { mongoDb } from "../config/mongo.js";
import { productImageBucket } from "../services/product-images.js";
import { ApiError } from "../utils/api-error.js";

export const uploadRouter = Router();

const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

uploadRouter.get("/:id", async (req, res, next) => {
  try {
    const id = String(req.params.id ?? "");
    if (!ObjectId.isValid(id)) {
      throw new ApiError(404, "Product image not found.");
    }

    const fileId = new ObjectId(id);
    const file = await mongoDb.collection("productImages.files").findOne({ _id: fileId });
    const metadata = file?.metadata as { contentType?: unknown } | undefined;
    const contentType = metadata?.contentType;
    if (!file || typeof contentType !== "string" || !imageTypes.has(contentType)) {
      throw new ApiError(404, "Product image not found.");
    }

    res.setHeader("Content-Type", contentType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    productImageBucket.openDownloadStream(fileId).on("error", next).pipe(res);
  } catch (error) {
    next(error);
  }
});
