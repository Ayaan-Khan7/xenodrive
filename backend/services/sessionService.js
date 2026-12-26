import crypto from "crypto";
import RevokedToken from "../models/RevokedToken.js";
import { verifyToken } from "../utils/jwt.js";

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

/**
 * Make one login token stop working before it expires
 */
export const revokeToken = async (token) => {
  let decoded;
  try {
    decoded = verifyToken(token);
  } catch {
    return; // Invalid or expired, so it doesn't work anyway
  }

  await RevokedToken.updateOne(
    { _id: hashToken(token) },
    { $set: { expires_at: new Date(decoded.exp * 1000) } },
    { upsert: true }
  );
};

export const isTokenRevoked = async (token) =>
  Boolean(await RevokedToken.exists({ _id: hashToken(token) }));
