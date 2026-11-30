import mongoose from "mongoose";

const authSessionSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true },
  accountId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { versionKey: false });

export const AuthSession = mongoose.model("AuthSession", authSessionSchema);
