import rateLimit from "express-rate-limit";
import { env } from "../config/env.js";

/**
 * Standard API rate limiter for general routes
 */
export const apiLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS, // Default: 15 minutes
  max: env.RATE_LIMIT_MAX, // Default: 1000 requests per window
  standardHeaders: true, // Return rate limit info in `RateLimit-*` headers
  legacyHeaders: false, // Disable `X-RateLimit-*` headers
  message: {
    success: false,
    error: "Too many requests from this IP, please try again later.",
    statusCode: 429,
  },
  skip: (req) => {
    // Skip rate limiting for internal health checks
    return req.path === "/api/health" || req.path === "/health";
  },
});

/**
 * Limits password guessing on protected share links (counts wrong passwords only)
 */
export const sharePasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req, res) =>
    res.statusCode !== 401 ||
    !(req.body?.password || req.query?.password || req.headers["x-share-password"]),
  message: {
    success: false,
    error: "Too many incorrect passwords. Please try again in 15 minutes.",
    statusCode: 429,
  },
});

/**
 * Stricter rate limiter for sensitive routes (e.g. auth login/register)
 */
export const strictLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 attempts
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: "Too many attempts from this IP, please try again in 15 minutes.",
    statusCode: 429,
  },
});

