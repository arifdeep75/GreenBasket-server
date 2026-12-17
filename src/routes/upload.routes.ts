import { ObjectId } from "mongodb";
import { Router } from "express";
import { mongoDb } from "../config/mongo.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import {
  ALLOWED_IMAGE_TYPES,
  createImageUploadMiddleware,
  getImageContentType,
  productImageBucket,
  saveProductImage,
} from "../services/product-images.js";
import { ApiError } from "../utils/api-error.js";

export const uploadRouter = Router();

const uploadAvatarImage = createImageUploadMiddleware("profile photo");

uploadRouter.post("/avatar", requireAuth, uploadAvatarImage, async (req, res, next) => {
  try {
    const authUser = (req as AuthenticatedRequest).authUser;
    if (!authUser) {
      throw new ApiError(401, "You need to sign in to continue.");
    }

    const file = req.file;
    if (!file) {
      throw new ApiError(400, "Choose an image file to upload.");
    }

    const contentType = getImageContentType(file.buffer);
    if (!contentType || contentType !== file.mimetype) {
      throw new ApiError(400, "The uploaded file is not a supported JPEG, PNG, or WebP image.");
    }

    const url = await saveProductImage(file.buffer, contentType, `avatar:${authUser.id}`);
    res.status(201).json({ success: true, data: { url } });
  } catch (error) {
    next(error);
  }
});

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
    if (!file || typeof contentType !== "string" || !ALLOWED_IMAGE_TYPES.has(contentType)) {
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
