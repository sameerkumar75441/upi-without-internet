import "dotenv/config";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import http from "node:http";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { Transaction, PacketClaim, User, Wallet, Beneficiary } from "./models/index.js";
import {
  initialiseKeys,
  publicKeyBase64,
  sha256,
  encrypt,
  decrypt,
} from "./services/crypto.service.js";
import {
  createPacket,
  inject,
  state,
  gossipOnce,
  bridgeUploads,
  resetMesh,
} from "./services/mesh.service.js";
import { corsOptions, env } from "./config/env.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { createPublisher, createSocketServer } from "./config/socket.js";
import { securityHeaders } from "./middleware/security.js";
import { healthRouter } from "./routes/health.routes.js";
import { authRouter } from "./routes/auth.routes.js";
import { walletRouter } from "./routes/wallet.routes.js";
import { transactionRouter } from "./routes/transaction.routes.js";
import { beneficiaryRouter } from "./routes/beneficiary.routes.js";
import { offlineRouter } from "./routes/offline.routes.js";
import { healthCheck } from "./controllers/health.controller.js";
import { authenticate } from "./middleware/authenticate.js";
import { authorize } from "./middleware/authorize.js";

const app = express();
const { port, packetMaxAgeSeconds: maxAge, idempotencyTtlSeconds: claimTtl } = env;
const httpServer = http.createServer(app);
const io = createSocketServer(httpServer);
app.disable("x-powered-by");
app.use(securityHeaders);
app.use(cors(corsOptions));
app.use(cookieParser());
app.use(express.json({ limit: "100kb" }));
initialiseKeys();
const publish = createPublisher(io);
const safeWallet = wallet => ({ _id: wallet._id, vpa: wallet.vpa, holderName: wallet.userId?.fullName || "Wallet user", balance: wallet.balance, role: wallet.userId?.role || "user", email: wallet.userId?.email || null });
const validAmount = value => Number.isFinite(Number(value)) && Number(value) > 0 && Number(value) <= 1000000;
function ownsWallet(req, vpa) { return req.wallet?.vpa === vpa || req.user?.role === "admin"; }

const demoAccounts = [
  { vpa: "alice@demo", fullName: "Alice", email: "alice.demo@meshpay.local", balance: 5000, role: "admin" },
  { vpa: "bob@demo", fullName: "Bob", email: "bob.demo@meshpay.local", balance: 1000, role: "user" },
  { vpa: "carol@demo", fullName: "Carol", email: "carol.demo@meshpay.local", balance: 2500, role: "user" },
  { vpa: "dave@demo", fullName: "Dave", email: "dave.demo@meshpay.local", balance: 500, role: "user" },
];
async function seed() {
  for (const account of demoAccounts) {
    let user = await User.findOne({ email: account.email });
    if (!user) user = await User.create({ fullName: account.fullName, email: account.email, role: account.role, passwordHash: await bcrypt.hash("DemoPassword123", 12) });
    await Wallet.updateOne({ userId: user._id }, { $setOnInsert: { userId: user._id, vpa: account.vpa, balance: account.balance, pinHash: await bcrypt.hash("1234", 12) } }, { upsert: true });
    if (account.role === "admin" && user.role !== "admin") { user.role = "admin"; await user.save(); }
  }
}
async function ingest(packet, bridgeNodeId, hopCount) {
  const packetHash = sha256(packet.ciphertext || "");
  try {
    await PacketClaim.create({
      packetHash,
      expiresAt: new Date(Date.now() + claimTtl * 1000),
    });
  } catch (e) {
    if (e.code === 11000)
      return {
        outcome: "DUPLICATE_DROPPED",
        packetHash,
        reason: null,
        transactionId: null,
      };
    return {
      outcome: "INVALID",
      packetHash: "?",
      reason: `internal_error: ${e.message}`,
      transactionId: null,
    };
  }
  let instruction;
  try {
    instruction = decrypt(packet.ciphertext);
  } catch {
    await Transaction.updateOne({ packetHash, status: "PENDING_SETTLEMENT" }, { $set: { status: "FAILED", failureCode: "DECRYPTION_FAILED", failureReason: "Packet could not be verified.", settledAt: new Date(), bridgeNodeId, hopCount } });
    return {
      outcome: "INVALID",
      packetHash,
      reason: "decryption_failed",
      transactionId: null,
    };
  }
  const age = (Date.now() - instruction.signedAt) / 1000;
  if (age > maxAge) {
    await Transaction.updateOne({ packetHash, status: "PENDING_SETTLEMENT" }, { $set: { status: "FAILED", failureCode: "PACKET_EXPIRED", failureReason: "Packet expired before settlement.", settledAt: new Date(), bridgeNodeId, hopCount } });
    return {
      outcome: "INVALID",
      packetHash,
      reason: "stale_packet",
      transactionId: null,
    };
  }
  if (age < -300) {
    await Transaction.updateOne({ packetHash, status: "PENDING_SETTLEMENT" }, { $set: { status: "FAILED", failureCode: "PACKET_FUTURE_DATED", failureReason: "Packet timestamp is invalid.", settledAt: new Date(), bridgeNodeId, hopCount } });
    return {
      outcome: "INVALID",
      packetHash,
      reason: "future_dated",
      transactionId: null,
    };
  }
  const session = await mongoose.startSession();
  try {
    let transaction;
    await session.withTransaction(async () => {
      // Keep the Java service's error distinction: an unknown VPA is invalid,
      // while a known account with too little balance gets a rejected ledger row.
      const knownSender = await Wallet.findOne({ vpa: instruction.senderVpa })
        .select("+pinHash")
        .session(session);
      if (!knownSender)
        throw new Error(`Unknown sender VPA: ${instruction.senderVpa}`);
      if (!(await bcrypt.compare(String(instruction.pin || ""), knownSender.pinHash)))
        throw new Error("invalid_pin");
      const sender = await Wallet.findOneAndUpdate(
        { vpa: instruction.senderVpa, balance: { $gte: instruction.amount } },
        { $inc: { balance: -instruction.amount } },
        { new: true, session },
      );
      const receiver = await Wallet.findOne({
        vpa: instruction.receiverVpa,
      }).session(session);
      if (!receiver)
        throw new Error(`Unknown receiver VPA: ${instruction.receiverVpa}`);
      const common = {
        transactionId: `MP-MESH-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        senderWalletId: knownSender._id,
        receiverWalletId: receiver._id,
        packetHash,
        senderVpa: instruction.senderVpa,
        receiverVpa: instruction.receiverVpa,
        amount: instruction.amount,
        initiatedAt: new Date(instruction.signedAt),
        settledAt: new Date(),
        bridgeNodeId,
        hopCount,
        channel: "OFFLINE_MESH",
      };
      const finalStatus = sender ? "SETTLED" : "REJECTED";
      if (sender) await Wallet.updateOne({ _id: receiver._id }, { $inc: { balance: instruction.amount } }, { session });
      transaction = await Transaction.findOneAndUpdate(
        { packetHash },
        { $set: { ...common, status: finalStatus } },
        { new: true, upsert: true, session, setDefaultsOnInsert: true },
      );
    });
    return {
      outcome: transaction.status === "SETTLED" ? "SETTLED" : "REJECTED",
      packetHash,
      reason: null,
      transactionId: transaction._id.toString(),
    };
  } catch (e) {
    await Transaction.updateOne(
      { packetHash, status: "PENDING_SETTLEMENT" },
      { $set: { status: "FAILED", failureCode: "SETTLEMENT_FAILED", failureReason: "Packet settlement failed.", settledAt: new Date(), bridgeNodeId, hopCount } },
    );
    return {
      outcome: "INVALID",
      packetHash,
      reason: `internal_error: ${e.message}`,
      transactionId: null,
    };
  } finally {
    await session.endSession();
  }
}
app.use("/api", healthRouter);
app.use("/api/auth", authRouter);
app.use("/api/wallets", walletRouter);
app.use("/api/transactions", transactionRouter);
app.use("/api/beneficiaries", beneficiaryRouter);
app.use("/api/offline", offlineRouter);
app.get("/health", healthCheck);
app.get("/api/accounts", authenticate, async (req, res) => {
  const filter = req.user.role === "admin" ? {} : { _id: req.wallet._id };
  const wallets = await Wallet.find(filter).populate("userId", "fullName role email").sort({ vpa: 1 }).lean();
  res.json(wallets.map(safeWallet));
});
app.get("/api/transactions", authenticate, async (req, res) => {
  const filter = req.user.role === "admin" ? {} : { $or: [{ senderVpa: req.wallet.vpa }, { receiverVpa: req.wallet.vpa }] };
  res.json(await Transaction.find(filter).sort({ _id: -1 }).limit(50).lean());
});
app.get("/api/mesh/state", authenticate, async (_, res) =>
  res.json(state(await PacketClaim.countDocuments())),
);
app.get("/api/wallet/:vpa", authenticate, async (req, res) => {
  if (!ownsWallet(req, req.params.vpa)) return res.status(403).json({ error: "You can only view your own wallet." });
  const wallet = await Wallet.findOne({ vpa: req.params.vpa }).populate("userId", "fullName email role").lean();
  if (!wallet) return res.status(404).json({ error: "Wallet not found." });
  res.json(safeWallet(wallet));
});
app.post("/api/wallet/topup", authenticate, async (req, res) => {
  const { vpa, amount } = req.body;
  if (!ownsWallet(req, vpa)) return res.status(403).json({ error: "You can only add funds to your own wallet." });
  if (!vpa || !validAmount(amount)) return res.status(400).json({ error: "Choose a wallet and enter an amount between ₹1 and ₹10,00,000." });
  const session = await mongoose.startSession();
  try {
    let wallet, transaction;
    await session.withTransaction(async () => {
      wallet = await Wallet.findOneAndUpdate({ vpa }, { $inc: { balance: Number(amount) } }, { new: true, session });
      if (!wallet) throw new Error("Wallet not found.");
      transaction = (await Transaction.create([{ packetHash: `topup:${crypto.randomUUID()}`, senderVpa: "meshpay:demo", receiverVpa: vpa, amount: Number(amount), signedAt: new Date(), settledAt: new Date(), bridgeNodeId: "demo-wallet", hopCount: 0, status: "SETTLED", channel: "TOPUP" }], { session }))[0];
    });
    res.json({ wallet: { id: wallet._id, vpa: wallet.vpa, balance: wallet.balance, currency: wallet.currency, status: wallet.status }, transaction });
    publish("wallet:update", { vpa, type: "topup", transactionId: transaction._id });
  } catch (e) { res.status(400).json({ error: e.message }); } finally { await session.endSession(); }
});
app.post("/api/wallet/transfer", authenticate, async (req, res) => {
  const { senderVpa, receiverVpa, amount, pin } = req.body;
  if (!ownsWallet(req, senderVpa)) return res.status(403).json({ error: "You can only send money from your own wallet." });
  if (!senderVpa || !receiverVpa || senderVpa === receiverVpa || !validAmount(amount) || !/^\d{4,8}$/.test(String(pin || "")))
    return res.status(400).json({ error: "Provide different wallets, a positive amount, and a 4–8 digit PIN." });
  const session = await mongoose.startSession();
  try {
    let tx;
    await session.withTransaction(async () => {
      const sender = await Wallet.findOne({ vpa: senderVpa }).select("+pinHash").session(session);
      if (!sender) throw new Error("Sender wallet not found.");
      if (!(await bcrypt.compare(String(pin), sender.pinHash))) throw new Error("Wallet PIN is incorrect.");
      const receiver = await Wallet.findOne({ vpa: receiverVpa }).session(session);
      if (!receiver) throw new Error("Recipient wallet not found.");
      const debited = await Wallet.findOneAndUpdate({ vpa: senderVpa, balance: { $gte: Number(amount) } }, { $inc: { balance: -Number(amount) } }, { new: true, session });
      const common = { packetHash: `online:${crypto.randomUUID()}`, senderVpa, receiverVpa, amount: Number(amount), signedAt: new Date(), settledAt: new Date(), bridgeNodeId: "online-demo", hopCount: 0, channel: "ONLINE" };
      if (!debited) { tx = (await Transaction.create([{ ...common, status: "REJECTED" }], { session }))[0]; return; }
      await Wallet.updateOne({ vpa: receiverVpa }, { $inc: { balance: Number(amount) } }, { session });
      tx = (await Transaction.create([{ ...common, status: "SETTLED" }], { session }))[0];
    });
    if (tx.status === "REJECTED") {
      res.status(400).json({ error: "Insufficient demo balance.", transaction: tx });
      publish("wallet:update", { senderVpa, receiverVpa, type: "transfer_rejected", transactionId: tx._id });
      return;
    }
    res.json({ transaction: tx });
    publish("wallet:update", { senderVpa, receiverVpa, type: "transfer", transactionId: tx._id });
    publish("transaction:settled", { senderVpa, receiverVpa, transactionId: tx._id });
  } catch (e) { res.status(400).json({ error: e.message }); } finally { await session.endSession(); }
});
app.get("/api/beneficiaries/:vpa", authenticate, async (req, res) => {
  if (!ownsWallet(req, req.params.vpa)) return res.status(403).json({ error: "You can only view your own beneficiaries." });
  const owner = await Wallet.findOne({ vpa: req.params.vpa });
  if (!owner) return res.status(404).json({ error: "Wallet not found." });
  res.json(await Beneficiary.find({ ownerWalletId: owner._id }).lean());
});
app.post("/api/beneficiaries", authenticate, async (req, res) => {
  const { ownerVpa, beneficiaryVpa } = req.body;
  if (!ownsWallet(req, ownerVpa)) return res.status(403).json({ error: "You can only edit your own beneficiaries." });
  if (!ownerVpa || !beneficiaryVpa || ownerVpa === beneficiaryVpa) return res.status(400).json({ error: "Choose another valid wallet." });
  const [owner, beneficiary] = await Promise.all([Wallet.findOne({ vpa: ownerVpa }), Wallet.findOne({ vpa: beneficiaryVpa }).populate("userId", "fullName")]);
  if (!owner || !beneficiary) return res.status(404).json({ error: "Wallet not found." });
  const saved = await Beneficiary.findOneAndUpdate({ ownerWalletId: owner._id, beneficiaryVpa }, { $setOnInsert: { ownerWalletId: owner._id, beneficiaryWalletId: beneficiary._id, beneficiaryVpa, displayName: beneficiary.userId?.fullName || beneficiaryVpa, isVerified: true } }, { new: true, upsert: true });
  res.status(201).json({ status: "beneficiary saved", beneficiary: saved });
});
app.post("/api/demo/send", authenticate, async (req, res) => {
  try {
    const {
      senderVpa,
      receiverVpa,
      amount,
      pin,
      ttl = 5,
      startDevice = "phone-alice",
    } = req.body;
    if (!ownsWallet(req, senderVpa)) return res.status(403).json({ error: "You can only create a packet from your own wallet." });
    if (!senderVpa || !receiverVpa || senderVpa === receiverVpa || !validAmount(amount) || !pin)
      return res.status(400).json({
        error: "senderVpa, receiverVpa, positive amount and pin are required",
      });
    const packet = createPacket(
      senderVpa,
      receiverVpa,
      amount,
      pin,
      ttl,
      encrypt,
    );
    inject(startDevice, packet);
    const [senderWallet, receiverWallet] = await Promise.all([Wallet.findOne({ vpa: senderVpa }), Wallet.findOne({ vpa: receiverVpa })]);
    if (!senderWallet || !receiverWallet) throw new Error("Sender or receiver wallet is unavailable.");
    await Transaction.create({ transactionId: `MP-MESH-${crypto.randomUUID().slice(0, 8).toUpperCase()}`, packetHash: sha256(packet.ciphertext), senderWalletId: senderWallet._id, receiverWalletId: receiverWallet._id, senderVpa, receiverVpa, amount: Number(amount), initiatedAt: new Date(packet.createdAt), bridgeNodeId: "awaiting-bridge", hopCount: 0, status: "PENDING_SETTLEMENT", channel: "OFFLINE_MESH" });
    const result = {
      packetId: packet.packetId,
      ciphertextPreview: `${packet.ciphertext.slice(0, 64)}...`,
      ttl: packet.ttl,
      injectedAt: startDevice,
    };
    publish("packet_injected", result);
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post("/api/mesh/gossip", authenticate, (_, res) => {
  const result = gossipOnce();
  publish("gossip_completed", result);
  res.json(result);
});
app.post("/api/mesh/flush", authenticate, async (_, res) => {
  const uploads = bridgeUploads();
  const results = await Promise.all(
    uploads.map(({ packet, bridgeNodeId }) =>
      ingest(packet, bridgeNodeId, 5 - packet.ttl).then((r) => ({
        bridgeNode: bridgeNodeId,
        packetId: packet.packetId.slice(0, 8),
        ...r,
      })),
    ),
  );
  const result = { uploadsAttempted: uploads.length, results };
  for (const item of results) {
    if (item.transactionId) {
      const transaction = await Transaction.findById(item.transactionId).lean();
      if (transaction) publish("wallet:update", { type: "offline_settlement", transactionId: transaction._id, senderVpa: transaction.senderVpa, receiverVpa: transaction.receiverVpa });
    }
  }
  publish("bridge_processed", result);
  res.json(result);
});
app.post("/api/mesh/reset", authenticate, async (_, res) => {
  resetMesh();
  await PacketClaim.deleteMany({});
  publish("mesh_reset");
  res.json({ status: "mesh and idempotency cache cleared" });
});
app.post("/api/demo/reset-all", authenticate, authorize("admin"), async (req, res) => {
  resetMesh();
  await PacketClaim.deleteMany({});
  const demoVpas = demoAccounts.map(account => account.vpa);
  await Transaction.deleteMany({ $or: [{ senderVpa: { $in: demoVpas } }, { receiverVpa: { $in: demoVpas } }] });
  for (const account of demoAccounts) {
    const user = await User.findOne({ email: account.email });
    if (user) await Wallet.updateOne({ userId: user._id }, { $set: { balance: account.balance, status: "ACTIVE" } });
  }
  publish("demo_reset");
  res.json({
    status: "demo balances, ledger, mesh and packet claims reset",
    pinHint: "All demo accounts use PIN 1234",
  });
});
app.post("/api/bridge/ingest", async (req, res) =>
  res.json(
    await ingest(
      req.body,
      req.get("X-Bridge-Node-Id") || "unknown",
      Number(req.get("X-Hop-Count") || 0),
    ),
  ),
);
connectDatabase()
  .then(async () => {
    await seed();
    httpServer.listen(port, () =>
      console.log(`UPI Mesh API listening on http://localhost:${port}`),
    );
  })
  .catch((e) => {
    console.error("MongoDB connection failed:", e.message);
    process.exit(1);
  });
function shutdown(signal) {
  console.log(`${signal} received, closing services`);
  httpServer.close(() => disconnectDatabase().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
