import mongoose from "mongoose";

const accountSchema = new mongoose.Schema({
  vpa: { type: String, required: true, unique: true },
  holderName: { type: String, required: true },
  balance: { type: Number, required: true, min: 0 },
  pinHash: { type: String, required: true, select: false },
  email: { type: String, lowercase: true, trim: true, sparse: true, unique: true, default: undefined },
  passwordHash: { type: String, select: false },
  role: { type: String, enum: ["user", "admin"], default: "user" },
  beneficiaries: { type: [String], default: [] },
}, { versionKey: "version", timestamps: true });

export const Account = mongoose.model("Account", accountSchema);
