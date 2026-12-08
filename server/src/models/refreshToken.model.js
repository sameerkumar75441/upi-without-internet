import mongoose from "mongoose";

const refreshTokenSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    tokenHash: { type: String, required: true, unique: true },
    deviceLabel: {
      type: String,
      trim: true,
      maxlength: 120,
      set: (value) => String(value || "Browser").slice(0, 120),
      default: "Browser",
    },
    expiresAt: { type: Date, required: true, expires: 0 },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

export const RefreshToken = mongoose.model("RefreshToken", refreshTokenSchema);
