import mongoose from "mongoose";
const { Schema } = mongoose;
const owner = { type: Schema.Types.ObjectId, required: true, index: true };
const node = new Schema(
  {
    owner,
    nodeId: { type: String, unique: true },
    name: String,
    type: { type: String, enum: ["SENDER", "RELAY", "BRIDGE"], required: true },
    active: { type: Boolean, default: true },
    internet: { type: Boolean, default: false },
    neighbors: [String],
  },
  { timestamps: true },
);
const packet = new Schema(
  {
    owner,
    packetId: { type: String, unique: true },
    clientTransactionId: { type: String, unique: true },
    origin: String,
    ciphertext: { type: String, select: false },
    hash: String,
    keyId: String,
    expiresAt: Date,
    purgeAt: { type: Date, expires: 0 },
    status: String,
    bridge: String,
    transactionId: String,
    maxHops: Number,
  },
  { timestamps: true },
);
const delivery = new Schema(
  {
    owner,
    nodeId: String,
    packetId: String,
    path: [String],
    purgeAt: { type: Date, expires: 0 },
  },
  { timestamps: true },
);
delivery.index({ nodeId: 1, packetId: 1 }, { unique: true });
export const MeshNode = mongoose.model("MeshNode", node);
export const MeshPacket = mongoose.model("MeshPacket", packet);
export const MeshDelivery = mongoose.model("MeshDelivery", delivery);
