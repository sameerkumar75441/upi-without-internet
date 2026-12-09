import mongoose from "mongoose";

const transactionSchema = new mongoose.Schema(
  {
    transactionId: { type: String, required: true, unique: true, index: true },
    clientTransactionId: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
    },
    senderWalletId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Wallet",
      required: true,
      index: true,
    },
    receiverWalletId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Wallet",
      required: true,
      index: true,
    },
    senderVpa: { type: String, required: true, index: true },
    receiverVpa: { type: String, required: true, index: true },
    amount: { type: Number, required: true, min: 0.01 },
    initiatedAt: { type: Date, required: true, default: Date.now },
    settledAt: { type: Date },
    status: {
      type: String,
      enum: [
        "PENDING_SETTLEMENT",
        "SETTLED",
        "FAILED",
        "REJECTED",
        "DUPLICATE",
      ],
      required: true,
      index: true,
    },
    channel: {
      type: String,
      enum: ["ONLINE", "OFFLINE", "OFFLINE_MESH", "TOPUP"],
      default: "OFFLINE_MESH",
    },
    failureCode: { type: String, default: null },
    failureReason: { type: String, default: null },
    packetHash: { type: String, unique: true, sparse: true },
    bridgeNodeId: { type: String },
    hopCount: { type: Number },
  },
  { versionKey: false, timestamps: true },
);

// Older installations have a non-sparse unique packetHash index.
transactionSchema.pre("validate", function () {
  if (this.isNew && this.packetHash == null && this.transactionId) {
    this.packetHash = "ledger:" + this.transactionId;
  }
});

transactionSchema.index({ senderWalletId: 1, createdAt: -1, _id: -1 });
transactionSchema.index({ receiverWalletId: 1, createdAt: -1, _id: -1 });

export const Transaction = mongoose.model("Transaction", transactionSchema);
