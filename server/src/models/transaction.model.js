import mongoose from "mongoose";

const transactionSchema = new mongoose.Schema({
  packetHash: { type: String, required: true, unique: true, index: true },
  senderVpa: { type: String, required: true },
  receiverVpa: { type: String, required: true },
  amount: { type: Number, required: true },
  signedAt: { type: Date, required: true },
  settledAt: { type: Date },
  bridgeNodeId: { type: String, required: true },
  hopCount: { type: Number, required: true },
  status: { type: String, enum: ["PENDING", "SETTLED", "REJECTED"], required: true },
  channel: { type: String, enum: ["ONLINE", "OFFLINE_MESH", "TOPUP"], default: "OFFLINE_MESH" },
}, { versionKey: false, timestamps: true });

export const Transaction = mongoose.model("Transaction", transactionSchema);
