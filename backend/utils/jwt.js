import crypto from "crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

/**
 * Generate a signed JWT token for a user
 * @param {Object} user - User document
 * @returns {string}
 */
export const generateToken = (user) => {
  // v: must match the user's token_version, which changes when the password is reset
  const payload = { id: user._id || user.id, v: user.token_version || 0 };
  return jwt.sign(payload, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN,
    jwtid: crypto.randomUUID(), // Two logins in the same second must not get the same token
  });
};

/**
 * Verify a JWT token
 * @param {string} token
 * @returns {Object} decoded token payload
 */
export const verifyToken = (token) => {
  return jwt.verify(token, env.JWT_SECRET);
};

/**
 * Read the login token from a request: HTTP-only cookie first, Bearer header as fallback
 * @param {import('express').Request} req
 * @returns {string|null}
 */
export const getTokenFromRequest = (req) => {
  let token = null;
  if (req.cookies && req.cookies.token) {
    token = req.cookies.token;
  } else if (
    req.headers.authorization &&
    req.headers.authorization.startsWith("Bearer ")
  ) {
    token = req.headers.authorization.split(" ")[1];
  }
  return token && token !== "none" ? token : null;
};

/**
 * Send JWT token in an HTTP-only cookie and JSON response
 * @param {Object} user - User document
 * @param {number} statusCode - HTTP status code
 * @param {import('express').Response} res - Express response object
 * @param {string} [message="Success"] - Optional success message
 */
export const sendTokenResponse = (user, statusCode, res, message = "Success") => {
  const token = generateToken(user);

  // Cookie expiration (7 days by default)
  const cookieExpiresDays = 7;
  const cookieOptions = {
    expires: new Date(Date.now() + cookieExpiresDays * 24 * 60 * 60 * 1000),
    httpOnly: true, // Prevent client-side JS from reading cookie
    secure: env.isProduction, // HTTPS only in production
    sameSite: env.isProduction ? "none" : "lax", // Supports cross-site in production if frontend/backend are on different domains
  };

  // Set HTTP-only cookie
  res.cookie("token", token, cookieOptions);

  const userJson = user.toJSON ? user.toJSON() : {
    id: (user._id || user.id).toString(),
    name: user.name,
    email: user.email,
    storage_used: user.storage_used,
    storage_limit: user.storage_limit,
    created_at: user.created_at,
  };

  return res.status(statusCode).json({
    success: true,
    message,
    token,
    user: userJson,
  });
};

