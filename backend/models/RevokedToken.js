import mongoose from "mongoose";

/**
 * Login tokens that were logged out before they expired.
 * Only a hash is stored, and MongoDB removes each entry once its token would have expired anyway.
 */
const revokedTokenSchema = new mongoose.Schema({
  _id: String, // SHA-256 of the token
  expires_at: {
    type: Date,
    required: true,
    index: { expires: 0 },
  },
});

const RevokedToken = mongoose.model("RevokedToken", revokedTokenSchema);

export default RevokedToken;
