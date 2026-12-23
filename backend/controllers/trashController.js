import Folder from "../models/Folder.js";
import File from "../models/File.js";
import FileVersion from "../models/FileVersion.js";
import { releaseStorageKeys, recalculateStorageUsed } from "../services/storageUsageService.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { logger } from "../utils/logger.js";

/**
 * @desc    Get all trashed files and folders for current user
 * @route   GET /api/trash
 * @access  Private
 */
export const getTrash = asyncHandler(async (req, res) => {
  const [files, folders] = await Promise.all([
    File.find({ owner_id: req.user._id, is_trashed: true }).sort({ trashed_at: -1 }),
    Folder.find({ owner_id: req.user._id, is_trashed: true }).sort({ trashed_at: -1 }),
  ]);

  return res.status(200).json({
    success: true,
    files,
    folders,
  });
});

/**
 * @desc    Empty trash (permanently delete all trashed files from R2 and MongoDB)
 * @route   POST /api/trash/empty, DELETE /api/trash/empty
 * @access  Private
 */
export const emptyTrash = asyncHandler(async (req, res) => {
  const trashedFiles = await File.find({
    owner_id: req.user._id,
    is_trashed: true,
  });

  // Remove the records first, then any stored objects nothing else refers to
  const trashedFileIds = trashedFiles.map((f) => f._id);
  const versions = await FileVersion.find({ file_id: { $in: trashedFileIds } })
    .select("storage_key")
    .lean();

  await Promise.all([
    FileVersion.deleteMany({ file_id: { $in: trashedFileIds } }),
    File.deleteMany({ _id: { $in: trashedFileIds } }),
    Folder.deleteMany({ owner_id: req.user._id, is_trashed: true }),
  ]);

  await releaseStorageKeys([...trashedFiles, ...versions].map((item) => item.storage_key));
  await recalculateStorageUsed(req.user._id);

  logger.info(`Emptied trash for user ${req.user.email}, ${trashedFiles.length} files permanently deleted`);

  return res.status(200).json({
    success: true,
    message: "Trash emptied successfully",
  });
});

