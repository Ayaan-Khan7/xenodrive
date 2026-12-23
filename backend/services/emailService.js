import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

/**
 * Send a password reset link through Resend (https://resend.com).
 * The link is never returned to the API caller. It is only printed to the console
 * when NODE_ENV is explicitly "development" and no email provider is configured.
 */
export const sendPasswordResetEmail = async ({ to, resetUrl }) => {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) {
    if (env.NODE_ENV === "development") {
      logger.info(`[dev only] Password reset link for ${to}: ${resetUrl}`);
    } else {
      logger.error("Password reset email NOT sent: set RESEND_API_KEY and EMAIL_FROM.");
    }
    return;
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [to],
      subject: "Reset your XenoDrive password",
      text: `Use this link to reset your XenoDrive password. It expires in 15 minutes.\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
    }),
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error(`Email provider returned status ${response.status}`);
  }
};
