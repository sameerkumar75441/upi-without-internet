import mongoose from "mongoose";

const beneficiarySchema = new mongoose.Schema(
  {
    ownerWalletId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Wallet",
      required: true,
      index: true,
    },
    beneficiaryWalletId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Wallet",
      default: null,
    },
    beneficiaryVpa: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    displayName: { type: String, required: true, trim: true, maxlength: 80 },
    isVerified: { type: Boolean, default: false },
  },
  { timestamps: true, versionKey: false },
);
beneficiarySchema.index(
  { ownerWalletId: 1, beneficiaryVpa: 1 },
  { unique: true },
);

export const Beneficiary = mongoose.model("Beneficiary", beneficiarySchema);
