import fs from "fs";
import path from "path";
import { Transform } from "stream";
import { pipeline } from "stream/promises";
import { Router } from "express";
import {
  requestUploadUrl,
  confirmUpload,
  getFiles,
  getDuplicateFiles,
  getPreviewUrl,
  renameFile,
  moveFile,
  trashFile,
  restoreFile,
  permanentDeleteFile,
} from "../controllers/fileController.js";
import {
  requestVersionUploadUrl,
  confirmVersionUpload,
  getFileVersions,
  restoreFileVersion,
  deleteFileVersion,
  downloadFileVersion,
} from "../controllers/versionController.js";
import { env } from "../config/env.js";
import { getLocalFilePath, verifyLocalUrl } from "../services/r2StorageService.js";
import { AppError } from "../utils/appError.js";
import { protect } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import {
  validateRequestUploadUrl,
  validateConfirmUpload,
  validateRename,
  validateMove,
} from "../validators/fileValidator.js";

const router = Router();

// ============================================================================
// Local storage upload & streaming fallback (simulates S3/R2 presigned URLs)
// Only reachable with a signed, unexpired URL, and disabled once object storage is configured
// ============================================================================
const requireSignedLocalUrl = (action) => (req, res, next) => {
  if (env.isR2Configured) {
    return next(new AppError("Local storage is disabled on this server", 404));
  }
  if (!verifyLocalUrl(action, req.query)) {
    return next(new AppError("Invalid or expired storage URL", 403));
  }
  next();
};

router.put("/storage/upload", requireSignedLocalUrl("upload"), async (req, res, next) => {
  let filePath;
  try {
    const maxBytes = Number(req.query.size);
    filePath = getLocalFilePath(req.query.key);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });

    let received = 0;
    const enforceSize = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        if (received > maxBytes) {
          callback(new AppError("Upload is larger than the declared file size", 413));
        } else {
          callback(null, chunk);
        }
      },
    });

    // "wx": a signed URL can create its object once, never overwrite an existing one
    await pipeline(req, enforceSize, fs.createWriteStream(filePath, { flags: "wx" }));
    res.status(200).send("Upload complete");
  } catch (err) {
    if (err.code === "EEXIST") {
      return next(new AppError("This upload URL has already been used", 409));
    }
    if (filePath) fs.rmSync(filePath, { force: true });
    next(err);
  }
});

router.get("/storage/content", requireSignedLocalUrl("content"), (req, res, next) => {
  try {
    const { key, name, download } = req.query;

    const filePath = getLocalFilePath(key);
    if (!fs.existsSync(filePath)) {
      return res.status(404).send("File not found");
    }

    const stat = fs.statSync(filePath);
    const disposition = download === "true" ? "attachment" : "inline";

    if (name) {
      res.setHeader(
        "Content-Disposition",
        `${disposition}; filename="${encodeURIComponent(name)}"`
      );
    }
    res.setHeader("Content-Length", stat.size);

    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// Protected API Routes (User authentication required)
// ============================================================================
router.use(protect);

// Presigned Direct Upload Flow
router.post("/request-upload-url", validate(validateRequestUploadUrl), requestUploadUrl);
router.post("/confirm-upload", validate(validateConfirmUpload), confirmUpload);

// File CRUD & Operations
router.get("/", getFiles);
router.get("/duplicates", getDuplicateFiles);
router.get("/:id/preview", getPreviewUrl);
router.patch("/:id/rename", validate(validateRename), renameFile);
router.patch("/:id/move", validate(validateMove), moveFile);
router.delete("/:id", trashFile);
router.post("/:id/restore", restoreFile);
router.patch("/:id/restore", restoreFile);
router.delete("/:id/permanent", permanentDeleteFile);

// File Version History Flow
router.post("/:id/versions/request-upload-url", requestVersionUploadUrl);
router.post("/:id/versions/confirm-upload", confirmVersionUpload);
router.get("/:id/versions", getFileVersions);
router.post("/:id/versions/:versionId/restore", restoreFileVersion);
router.delete("/:id/versions/:versionId", deleteFileVersion);
router.get("/:id/versions/:versionId/download", downloadFileVersion);

export default router;
