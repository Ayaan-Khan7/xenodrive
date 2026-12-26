import crypto from "crypto";
import dotenv from "dotenv";

// Load environment variables from .env file
dotenv.config();

// Values that can be read in this repository, so anyone could sign a login with them
const PUBLIC_JWT_SECRETS = [
  "xenodrive_dev_secret_key_change_in_prod",
  "replace_with_a_secure_64_character_hex_secret_in_production",
];

const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (secret?.trim() && !PUBLIC_JWT_SECRETS.includes(secret.trim())) return secret;

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "JWT_SECRET is missing or still the example value, so anyone could forge a login. Generate one with: " +
        `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
    );
  }

  console.warn("JWT_SECRET is not set: using a random one, so logins end when the server restarts.");
  return crypto.randomBytes(32).toString("hex");
};

export const env = {
  NODE_ENV: process.env.NODE_ENV || "development",
  PORT: parseInt(process.env.PORT, 10) || 5000,
  MONGODB_URI: process.env.MONGODB_URI || "mongodb://localhost:27017/cloudvault",
  CLIENT_URL: process.env.CLIENT_URL || "http://localhost:5173",
  RATE_LIMIT_WINDOW_MS: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000,
  RATE_LIMIT_MAX: parseInt(process.env.RATE_LIMIT_MAX, 10) || 1000,
  JWT_SECRET: getJwtSecret(),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || "7d",

  // Transactional email (password resets) via Resend
  RESEND_API_KEY: process.env.RESEND_API_KEY || "",
  EMAIL_FROM: process.env.EMAIL_FROM || "",

  // S3-Compatible Object Storage (Cloudflare R2, Supabase S3, etc.)
  R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID || "",
  R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID || "",
  R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY || "",
  R2_BUCKET_NAME: process.env.R2_BUCKET_NAME || "cloudvault",
  R2_PUBLIC_DOMAIN: process.env.R2_PUBLIC_DOMAIN || "",
  R2_ENDPOINT: process.env.R2_ENDPOINT || (process.env.R2_ACCOUNT_ID ? `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : ""),
  R2_REGION: process.env.R2_REGION || "auto",

  // Storage and File Limits
  MAX_FILE_SIZE: parseInt(process.env.MAX_FILE_SIZE, 10) || 52428800, // 50 MB default per file
  DEFAULT_STORAGE_LIMIT: parseInt(process.env.DEFAULT_STORAGE_LIMIT, 10) || 1073741824, // 1 GB default user quota
  PRESIGNED_URL_EXPIRES_IN: parseInt(process.env.PRESIGNED_URL_EXPIRES_IN, 10) || 3600, // 1 hour

  isProduction: process.env.NODE_ENV === "production",
  isDevelopment: process.env.NODE_ENV !== "production",
  isR2Configured: Boolean(
    (process.env.R2_ENDPOINT || process.env.R2_ACCOUNT_ID) &&
    process.env.R2_ACCESS_KEY_ID &&
    process.env.R2_SECRET_ACCESS_KEY &&
    process.env.R2_BUCKET_NAME
  ),
};
