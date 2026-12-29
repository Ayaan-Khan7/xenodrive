import mongoose from "mongoose";

/**
 * Marks an uploaded object as being confirmed. The storage key is the _id, so of several
 * parallel confirmations MongoDB lets only one insert succeed.
 * Entries are only needed while a confirmation runs, so MongoDB removes them after an hour.
 */
const uploadClaimSchema = new mongoose.Schema({
  _id: String, // storage_key
  created_at: {
    type: Date,
    default: Date.now,
    expires: 60 * 60,
  },
});

const UploadClaim = mongoose.model("UploadClaim", uploadClaimSchema);

export default UploadClaim;
