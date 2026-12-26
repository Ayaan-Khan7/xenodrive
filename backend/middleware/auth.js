import User from "../models/User.js";
import { isTokenRevoked } from "../services/sessionService.js";
import { getTokenFromRequest, verifyToken } from "../utils/jwt.js";
import { AppError } from "../utils/appError.js";
import { asyncHandler } from "../utils/asyncHandler.js";

/**
 * Middleware to protect private routes
 * Verifies JWT token from HTTP-only cookie or Bearer authorization header
 */
export const protect = asyncHandler(async (req, res, next) => {
  const token = getTokenFromRequest(req);

  // If no token found
  if (!token) {
    return next(
      new AppError("You are not logged in. Please log in to access this resource.", 401)
    );
  }

  try {
    // Verify token
    const decoded = verifyToken(token);

    // Check if user still exists
    const [currentUser, revoked] = await Promise.all([
      User.findById(decoded.id),
      isTokenRevoked(token),
    ]);
    if (!currentUser) {
      return next(
        new AppError("The user belonging to this token no longer exists.", 401)
      );
    }

    // Reject tokens that were logged out, or issued before the last password reset.
    // Tokens from before token_version existed have no v and count as version 0.
    if (revoked || (decoded.v || 0) !== (currentUser.token_version || 0)) {
      return next(new AppError("Your session has ended. Please log in again.", 401));
    }

    // Attach user to request object
    req.user = currentUser;
    next();
  } catch (error) {
    if (error.name === "TokenExpiredError") {
      return next(new AppError("Your session has expired. Please log in again.", 401));
    }
    return next(new AppError("Invalid authentication token. Please log in again.", 401));
  }
});

