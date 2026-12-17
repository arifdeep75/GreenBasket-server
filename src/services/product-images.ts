import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import { GridFSBucket } from "mongodb";
import multer from "multer";
import { mongoDb } from "../config/mongo.js";
import { ApiError } from "../utils/api-error.js";

export const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
export const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export const productImageBucket = new GridFSBucket(mongoDb, {
  bucketName: "productImages",
});

export function getImageContentType(buffer: Buffer): string | null {
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

export function createImageUploadMiddleware(label = "image"): RequestHandler {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMAGE_SIZE },
    fileFilter: (_req, file, callback) => {
      if (!ALLOWED_IMAGE_TYPES.has(file.mimetype)) {
        callback(new ApiError(400, `Upload a JPEG, PNG, or WebP ${label}.`));
        return;
      }
      callback(null, true);
    },
  });

  return (req, res, next) => {
    upload.single("image")(req, res, (error: unknown) => {
      if (error instanceof multer.MulterError) {
        next(
          new ApiError(
            400,
            error.code === "LIMIT_FILE_SIZE"
              ? "Images must be 5 MB or smaller."
              : "The image file could not be processed.",
          ),
        );
        return;
      }
      next(error);
    });
  };
}

export function saveProductImage(
  buffer: Buffer,
  contentType: string,
  ownerId: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const upload = productImageBucket.openUploadStream(randomUUID(), {
      metadata: { contentType, storeId: ownerId },
    });
    upload.once("error", reject);
    upload.once("finish", () => resolve(`/api/uploads/${upload.id.toString()}`));
    upload.end(buffer);
  });
}
