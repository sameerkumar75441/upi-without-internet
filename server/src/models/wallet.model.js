import mongoose from "mongoose";

const walletSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      index: true,
    },
    vpa: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: /^[a-z0-9][a-z0-9._-]{1,30}@[a-z][a-z0-9-]{1,30}$/,
    },
    balance: { type: Number, required: true, min: 0, default: 0 },
    currency: { type: String, enum: ["INR"], default: "INR" },
    pinHash: { type: String, required: true, select: false },
    status: {
      type: String,
      enum: ["ACTIVE", "BLOCKED"],
      default: "ACTIVE",
      index: true,
    },
  },
  { timestamps: true, versionKey: false },
);

export const Wallet = mongoose.model("Wallet", walletSchema);
