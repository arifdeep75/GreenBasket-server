import { randomUUID } from "node:crypto";
import { GridFSBucket } from "mongodb";
import { mongoDb } from "../config/mongo.js";

export const productImageBucket = new GridFSBucket(mongoDb, {
  bucketName: "productImages",
});

export function saveProductImage(
  buffer: Buffer,
  contentType: string,
  storeId: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const upload = productImageBucket.openUploadStream(randomUUID(), {
      metadata: { contentType, storeId },
    });
    upload.once("error", reject);
    upload.once("finish", () => resolve(`/api/uploads/${upload.id.toString()}`));
    upload.end(buffer);
  });
}
