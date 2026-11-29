import "dotenv/config";
import express from "express";
import cors from "cors";
import mongoose from "mongoose";
import http from "node:http";
import crypto from "node:crypto";
import { Server } from "socket.io";
import { Account, Transaction, PacketClaim, AuthSession } from "./models.js";
import {
  initialiseKeys,
  publicKeyBase64,
  sha256,
  encrypt,
  decrypt,
} from "./crypto.js";
import {
  createPacket,
  inject,
  state,
  gossipOnce,
  bridgeUploads,
  resetMesh,
} from "./mesh.js";

const app = express(),
  port = Number(process.env.PORT || 8080),
  maxAge = Number(process.env.PACKET_MAX_AGE_SECONDS || 86400),
  claimTtl = Number(process.env.IDEMPOTENCY_TTL_SECONDS || 86400);
const allowedOrigins = (
  process.env.CORS_ORIGIN || "http://127.0.0.1:5173,http://localhost:5173"
)
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const corsOptions = {
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed by CORS"));
  },
  methods: ["GET", "POST"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Bridge-Node-Id", "X-Hop-Count"],
};
const httpServer = http.createServer(app);
const io = new Server(httpServer, { cors: corsOptions });
app.disable("x-powered-by");
app.use((_, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});
app.use(cors(corsOptions));
app.use(express.json({ limit: "100kb" }));
initialiseKeys();
const publish = (type, payload = {}) =>
  io.emit("mesh:update", { type, occurredAt: Date.now(), ...payload });
const safeAccount = account => ({ _id: account._id, vpa: account.vpa, holderName: account.holderName, balance: account.balance, role: account.role || "user", email: account.email || null, beneficiaries: account.beneficiaries || [] });
const validAmount = value => Number.isFinite(Number(value)) && Number(value) > 0 && Number(value) <= 1000000;
function createToken() { return crypto.randomBytes(32).toString("hex"); }
function hashToken(token) { return sha256(token); }
function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  return `${salt}:${crypto.scryptSync(String(password), salt, 64).toString("hex")}`;
}
function passwordMatches(password, stored) {
  if (!stored?.includes(":")) return stored === sha256(String(password));
  const [salt, digest] = stored.split(":");
  const actual = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(digest, "hex"), Buffer.from(actual, "hex"));
}
async function requireSession(req, res, next) {
  const token = (req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ error: "Please sign in to continue." });
  const session = await AuthSession.findOne({ tokenHash: hashToken(token) });
  if (!session) return res.status(401).json({ error: "Your session has expired. Please sign in again." });
  const account = await Account.findById(session.accountId).select("+pinHash");
  if (!account) return res.status(401).json({ error: "Wallet account is unavailable." });
  req.wallet = account;
  next();
}
function ownsWallet(req, vpa) { return req.wallet?.vpa === vpa || req.wallet?.role === "admin"; }

const demoAccounts = [
  { vpa: "alice@demo", holderName: "Alice", balance: 5000, role: "admin" },
  { vpa: "bob@demo", holderName: "Bob", balance: 1000 },
  { vpa: "carol@demo", holderName: "Carol", balance: 2500 },
  { vpa: "dave@demo", holderName: "Dave", balance: 500 },
];
async function seed() {
  for (const account of demoAccounts) {
    await Account.updateOne({ vpa: account.vpa }, { $setOnInsert: { ...account, pinHash: sha256("1234") } }, { upsert: true });
  }
  await Account.updateOne({ vpa: "alice@demo" }, { $set: { role: "admin" } });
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
    await Transaction.updateOne({ packetHash, status: "PENDING" }, { $set: { status: "REJECTED", settledAt: new Date(), bridgeNodeId, hopCount } });
    return {
      outcome: "INVALID",
      packetHash,
      reason: "decryption_failed",
      transactionId: null,
    };
  }
  const age = (Date.now() - instruction.signedAt) / 1000;
  if (age > maxAge) {
    await Transaction.updateOne({ packetHash, status: "PENDING" }, { $set: { status: "REJECTED", settledAt: new Date(), bridgeNodeId, hopCount } });
    return {
      outcome: "INVALID",
      packetHash,
      reason: "stale_packet",
      transactionId: null,
    };
  }
  if (age < -300) {
    await Transaction.updateOne({ packetHash, status: "PENDING" }, { $set: { status: "REJECTED", settledAt: new Date(), bridgeNodeId, hopCount } });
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
      const knownSender = await Account.findOne({ vpa: instruction.senderVpa })
        .select("+pinHash")
        .session(session);
      if (!knownSender)
        throw new Error(`Unknown sender VPA: ${instruction.senderVpa}`);
      if (knownSender.pinHash !== instruction.pinHash)
        throw new Error("invalid_pin");
      const sender = await Account.findOneAndUpdate(
        { vpa: instruction.senderVpa, balance: { $gte: instruction.amount } },
        { $inc: { balance: -instruction.amount } },
        { new: true, session },
      );
      const receiver = await Account.findOne({
        vpa: instruction.receiverVpa,
      }).session(session);
      if (!receiver)
        throw new Error(`Unknown receiver VPA: ${instruction.receiverVpa}`);
      const common = {
        packetHash,
        senderVpa: instruction.senderVpa,
        receiverVpa: instruction.receiverVpa,
        amount: instruction.amount,
        signedAt: new Date(instruction.signedAt),
        settledAt: new Date(),
        bridgeNodeId,
        hopCount,
        channel: "OFFLINE_MESH",
      };
      const finalStatus = sender ? "SETTLED" : "REJECTED";
      if (sender) await Account.updateOne({ _id: receiver._id }, { $inc: { balance: instruction.amount } }, { session });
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
      { packetHash, status: "PENDING" },
      { $set: { status: "REJECTED", settledAt: new Date(), bridgeNodeId, hopCount } },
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
app.get("/api/server-key", (_, res) =>
  res.json({
    publicKey: publicKeyBase64(),
    algorithm: "RSA-2048 / OAEP-SHA256",
    hybridScheme: "RSA-OAEP encrypts an AES-256-GCM session key",
  }),
);
app.get("/health", (_, res) =>
  res.status(200).json({
    status: "ok",
    service: "upi-offline-mesh-api",
    timestamp: new Date().toISOString(),
  }),
);
app.get("/api/accounts", requireSession, async (_, res) =>
  res.json((await Account.find().sort({ vpa: 1 }).lean()).map(safeAccount)),
);
app.get("/api/transactions", requireSession, async (req, res) => {
  const filter = req.wallet.role === "admin" ? {} : { $or: [{ senderVpa: req.wallet.vpa }, { receiverVpa: req.wallet.vpa }] };
  res.json(await Transaction.find(filter).sort({ _id: -1 }).limit(50).lean());
});
app.get("/api/mesh/state", requireSession, async (_, res) =>
  res.json(state(await PacketClaim.countDocuments())),
);
app.get("/api/auth/demo", async (_, res) => {
  const accounts = await Account.find().sort({ vpa: 1 }).lean();
  res.json({ demo: true, message: "Choose a demo wallet to enter. PIN: 1234", accounts: accounts.map(safeAccount) });
});
app.post("/api/auth/demo-login", async (req, res) => {
  const account = await Account.findOne({ vpa: req.body.vpa }).select("+pinHash");
  if (!account || account.pinHash !== sha256(String(req.body.pin || ""))) return res.status(401).json({ error: "Demo wallet PIN is incorrect." });
  const token = createToken();
  await AuthSession.create({ tokenHash: hashToken(token), accountId: account._id, expiresAt: new Date(Date.now() + 30 * 86400000) });
  res.json({ token, account: safeAccount(account) });
});
app.post("/api/auth/signup", async (req, res) => {
  try {
    const { holderName, email, password, pin = "1234" } = req.body;
    if (!holderName?.trim() || !/^\S+@\S+\.\S+$/.test(email || "") || typeof password !== "string" || password.length < 8 || !/^\d{4,8}$/.test(String(pin)))
      return res.status(400).json({ error: "Enter a name, valid email, password (8+ chars), and 4–8 digit wallet PIN." });
    const local = email.toLowerCase().split("@")[0].replace(/[^a-z0-9]/g, "").slice(0, 12) || "user";
    let vpa = `${local}@meshpay`, suffix = 1;
    while (await Account.exists({ vpa })) vpa = `${local}${suffix++}@meshpay`;
    const account = await Account.create({ vpa, holderName: holderName.trim(), email: email.toLowerCase(), passwordHash: hashPassword(password), pinHash: sha256(String(pin)), balance: 0 });
    const token = createToken();
    await AuthSession.create({ tokenHash: hashToken(token), accountId: account._id, expiresAt: new Date(Date.now() + 30 * 86400000) });
    res.status(201).json({ token, account: safeAccount(account) });
    publish("account:created", { vpa });
  } catch (e) { res.status(e.code === 11000 ? 409 : 400).json({ error: e.code === 11000 ? "An account with this email already exists." : e.message }); }
});
app.post("/api/auth/login", async (req, res) => {
  const { email, password, vpa, pin } = req.body;
  const account = email ? await Account.findOne({ email: String(email).toLowerCase() }).select("+passwordHash") : await Account.findOne({ vpa }).select("+pinHash");
  const accepted = account && (email ? passwordMatches(password, account.passwordHash) : account.pinHash === sha256(String(pin || "")));
  if (!accepted) return res.status(401).json({ error: "Wallet credentials were not accepted." });
  const token = createToken();
  await AuthSession.create({ tokenHash: hashToken(token), accountId: account._id, expiresAt: new Date(Date.now() + 30 * 86400000) });
  res.json({ token, account: safeAccount(account) });
});
app.post("/api/auth/logout", async (req, res) => {
  const token = (req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (token) await AuthSession.deleteOne({ tokenHash: hashToken(token) });
  res.json({ status: "signed out" });
});
app.get("/api/wallet/:vpa", requireSession, async (req, res) => {
  if (!ownsWallet(req, req.params.vpa)) return res.status(403).json({ error: "You can only view your own wallet." });
  const account = await Account.findOne({ vpa: req.params.vpa }).lean();
  if (!account) return res.status(404).json({ error: "Wallet not found." });
  res.json(safeAccount(account));
});
app.post("/api/wallet/topup", requireSession, async (req, res) => {
  const { vpa, amount } = req.body;
  if (!ownsWallet(req, vpa)) return res.status(403).json({ error: "You can only add funds to your own wallet." });
  if (!vpa || !validAmount(amount)) return res.status(400).json({ error: "Choose a wallet and enter an amount between ₹1 and ₹10,00,000." });
  const session = await mongoose.startSession();
  try {
    let account, transaction;
    await session.withTransaction(async () => {
      account = await Account.findOneAndUpdate({ vpa }, { $inc: { balance: Number(amount) } }, { new: true, session });
      if (!account) throw new Error("Wallet not found.");
      transaction = (await Transaction.create([{ packetHash: `topup:${crypto.randomUUID()}`, senderVpa: "meshpay:demo", receiverVpa: vpa, amount: Number(amount), signedAt: new Date(), settledAt: new Date(), bridgeNodeId: "demo-wallet", hopCount: 0, status: "SETTLED", channel: "TOPUP" }], { session }))[0];
    });
    res.json({ account: safeAccount(account), transaction });
    publish("wallet:update", { vpa, type: "topup", transactionId: transaction._id });
  } catch (e) { res.status(400).json({ error: e.message }); } finally { await session.endSession(); }
});
app.post("/api/wallet/transfer", requireSession, async (req, res) => {
  const { senderVpa, receiverVpa, amount, pin } = req.body;
  if (!ownsWallet(req, senderVpa)) return res.status(403).json({ error: "You can only send money from your own wallet." });
  if (!senderVpa || !receiverVpa || senderVpa === receiverVpa || !validAmount(amount) || !/^\d{4,8}$/.test(String(pin || "")))
    return res.status(400).json({ error: "Provide different wallets, a positive amount, and a 4–8 digit PIN." });
  const session = await mongoose.startSession();
  try {
    let tx;
    await session.withTransaction(async () => {
      const sender = await Account.findOne({ vpa: senderVpa }).select("+pinHash").session(session);
      if (!sender) throw new Error("Sender wallet not found.");
      if (sender.pinHash !== sha256(String(pin))) throw new Error("Wallet PIN is incorrect.");
      const receiver = await Account.findOne({ vpa: receiverVpa }).session(session);
      if (!receiver) throw new Error("Recipient wallet not found.");
      const debited = await Account.findOneAndUpdate({ vpa: senderVpa, balance: { $gte: Number(amount) } }, { $inc: { balance: -Number(amount) } }, { new: true, session });
      const common = { packetHash: `online:${crypto.randomUUID()}`, senderVpa, receiverVpa, amount: Number(amount), signedAt: new Date(), settledAt: new Date(), bridgeNodeId: "online-demo", hopCount: 0, channel: "ONLINE" };
      if (!debited) { tx = (await Transaction.create([{ ...common, status: "REJECTED" }], { session }))[0]; return; }
      await Account.updateOne({ vpa: receiverVpa }, { $inc: { balance: Number(amount) } }, { session });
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
app.get("/api/beneficiaries/:vpa", requireSession, async (req, res) => {
  if (!ownsWallet(req, req.params.vpa)) return res.status(403).json({ error: "You can only view your own beneficiaries." });
  const owner = await Account.findOne({ vpa: req.params.vpa });
  if (!owner) return res.status(404).json({ error: "Wallet not found." });
  res.json(await Account.find({ vpa: { $in: owner.beneficiaries } }).select("vpa holderName").lean());
});
app.post("/api/beneficiaries", requireSession, async (req, res) => {
  const { ownerVpa, beneficiaryVpa } = req.body;
  if (!ownsWallet(req, ownerVpa)) return res.status(403).json({ error: "You can only edit your own beneficiaries." });
  if (!ownerVpa || !beneficiaryVpa || ownerVpa === beneficiaryVpa) return res.status(400).json({ error: "Choose another valid wallet." });
  const [owner, beneficiary] = await Promise.all([Account.findOne({ vpa: ownerVpa }), Account.findOne({ vpa: beneficiaryVpa })]);
  if (!owner || !beneficiary) return res.status(404).json({ error: "Wallet not found." });
  await Account.updateOne({ vpa: ownerVpa }, { $addToSet: { beneficiaries: beneficiaryVpa } });
  res.json({ status: "beneficiary saved", beneficiary: safeAccount(beneficiary) });
});
app.post("/api/demo/send", requireSession, async (req, res) => {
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
    await Transaction.create({ packetHash: sha256(packet.ciphertext), senderVpa, receiverVpa, amount: Number(amount), signedAt: new Date(packet.createdAt), bridgeNodeId: "awaiting-bridge", hopCount: 0, status: "PENDING", channel: "OFFLINE_MESH" });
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
app.post("/api/mesh/gossip", requireSession, (_, res) => {
  const result = gossipOnce();
  publish("gossip_completed", result);
  res.json(result);
});
app.post("/api/mesh/flush", requireSession, async (_, res) => {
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
app.post("/api/mesh/reset", requireSession, async (_, res) => {
  resetMesh();
  await PacketClaim.deleteMany({});
  publish("mesh_reset");
  res.json({ status: "mesh and idempotency cache cleared" });
});
app.post("/api/demo/reset-all", requireSession, async (req, res) => {
  if (req.wallet.role !== "admin") return res.status(403).json({ error: "Only the demo administrator can reset all data." });
  resetMesh();
  await PacketClaim.deleteMany({});
  const demoVpas = demoAccounts.map(account => account.vpa);
  await Transaction.deleteMany({ $or: [{ senderVpa: { $in: demoVpas } }, { receiverVpa: { $in: demoVpas } }] });
  for (const account of demoAccounts) {
    await Account.updateOne({ vpa: account.vpa }, { $set: { ...account, pinHash: sha256("1234"), beneficiaries: [] } }, { upsert: true });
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
mongoose
  .connect(
    process.env.MONGODB_URI ||
      "mongodb://localhost:27017/upi_mesh?replicaSet=rs0",
  )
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
  httpServer.close(() => mongoose.disconnect().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
