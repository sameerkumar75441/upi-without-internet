import mongoose from "mongoose";

const accountSchema = new mongoose.Schema(
  {
    vpa: { type: String, required: true, unique: true },
    holderName: { type: String, required: true },
    balance: { type: Number, required: true, min: 0 },
    pinHash: { type: String, required: true, select: false },
    email: { type: String, lowercase: true, trim: true, sparse: true, unique: true, default: undefined },
    passwordHash: { type: String, select: false },
    role: { type: String, enum: ["user", "admin"], default: "user" },
    beneficiaries: { type: [String], default: [] },
  },
  { versionKey: "version", timestamps: true },
);

const transactionSchema = new mongoose.Schema(
  {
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
  },
  { versionKey: false, timestamps: true },
);

// A TTL-backed claim is made before decrypting. It is MongoDB's durable equivalent
// of ConcurrentHashMap.putIfAbsent / Redis SET NX in the Java version.
const claimSchema = new mongoose.Schema(
  {
    packetHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { versionKey: false },
);

export const Account = mongoose.model("Account", accountSchema);
export const Transaction = mongoose.model("Transaction", transactionSchema);
export const PacketClaim = mongoose.model("PacketClaim", claimSchema);

const authSessionSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true },
  accountId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { versionKey: false });
export const AuthSession = mongoose.model("AuthSession", authSessionSchema);
