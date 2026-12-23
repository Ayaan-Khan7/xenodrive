import File from "../models/File.js";
import FileVersion from "../models/FileVersion.js";
import User from "../models/User.js";
import { deleteObjectsFromR2 } from "./r2StorageService.js";
import { logger } from "../utils/logger.js";

const MAX_KEYS_PER_BULK_DELETE = 1000; // S3 DeleteObjects limit

/**
 * Delete stored objects that no File or FileVersion refers to any more.
 * Deduplicated files share one object, so call this AFTER removing the database
 * records: whatever is still referenced is kept.
 */
export const releaseStorageKeys = async (keys) => {
  const candidates = [...new Set(keys.filter(Boolean))];
  if (candidates.length === 0) return;

  const [fileKeys, versionKeys] = await Promise.all([
    File.distinct("storage_key", { storage_key: { $in: candidates } }),
    FileVersion.distinct("storage_key", { storage_key: { $in: candidates } }),
  ]);
  const inUse = new Set([...fileKeys, ...versionKeys]);
  const unused = candidates.filter((key) => !inUse.has(key));

  for (let i = 0; i < unused.length; i += MAX_KEYS_PER_BULK_DELETE) {
    const batch = unused.slice(i, i + MAX_KEYS_PER_BULK_DELETE);
    try {
      await deleteObjectsFromR2(batch);
    } catch (err) {
      // The records are already gone, so report the leftover objects instead of failing the request
      logger.error("Could not delete unreferenced storage objects", { keys: batch, error: err.message });
    }
  }
};

/**
 * Recalculate a user's storage usage. Each stored object counts once, including
 * those held by trashed files and old versions, because they still occupy space.
 */
export const recalculateStorageUsed = async (userId) => {
  const [files, versions] = await Promise.all([
    File.find({ owner_id: userId }).select("storage_key size").lean(),
    FileVersion.find({ uploaded_by: userId }).select("storage_key size").lean(),
  ]);

  const sizeByKey = new Map();
  for (const item of [...files, ...versions]) {
    sizeByKey.set(item.storage_key, item.size || 0);
  }
  const storageUsed = [...sizeByKey.values()].reduce((sum, size) => sum + size, 0);

  await User.updateOne({ _id: userId }, { $set: { storage_used: storageUsed } });
  return storageUsed;
};
