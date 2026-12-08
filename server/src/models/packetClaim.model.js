import mongoose from "mongoose";

const packetClaimSchema = new mongoose.Schema(
  {
    packetHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { versionKey: false },
);

export const PacketClaim = mongoose.model("PacketClaim", packetClaimSchema);
