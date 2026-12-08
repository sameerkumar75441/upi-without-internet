import "dotenv/config";
import { activity, admin } from "./routes/activity.routes.js";
import { simulationRouter } from "./routes/simulation.routes.js";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import http from "node:http";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import {
  Transaction,
  PacketClaim,
  User,
  Wallet,
  Beneficiary,
} from "./models/index.js";
import { initialiseKeys } from "./services/crypto.service.js";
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
const {
  port,
  packetMaxAgeSeconds: maxAge,
  idempotencyTtlSeconds: claimTtl,
} = env;
const httpServer = http.createServer(app);
const io = createSocketServer(httpServer);
app.disable("x-powered-by");
app.use(securityHeaders);
app.use(cors(corsOptions));
app.use(cookieParser());
app.use(express.json({ limit: "100kb" }));
initialiseKeys();
const publish = createPublisher(io);
const safeWallet = (wallet) => ({
  _id: wallet._id,
  vpa: wallet.vpa,
  holderName: wallet.userId?.fullName || "Wallet user",
  balance: wallet.balance,
  role: wallet.userId?.role || "user",
  email: wallet.userId?.email || null,
});
const validAmount = (value) =>
  Number.isFinite(Number(value)) &&
  Number(value) > 0 &&
  Number(value) <= 1000000;
function ownsWallet(req, vpa) {
  return req.wallet?.vpa === vpa || req.user?.role === "admin";
}

const demoAccounts = [
  {
    vpa: "alice@demo",
    fullName: "Alice",
    email: "alice.demo@meshpay.local",
    balance: 5000,
    role: "user",
  },
  {
    vpa: "bob@demo",
    fullName: "Bob",
    email: "bob.demo@meshpay.local",
    balance: 1000,
    role: "user",
  },
  {
    vpa: "carol@demo",
    fullName: "Carol",
    email: "carol.demo@meshpay.local",
    balance: 2500,
    role: "user",
  },
  {
    vpa: "dave@demo",
    fullName: "Dave",
    email: "dave.demo@meshpay.local",
    balance: 500,
    role: "user",
  },
];
async function seed() {
  for (const account of demoAccounts) {
    let user = await User.findOne({ email: account.email });
    if (!user)
      user = await User.create({
        fullName: account.fullName,
        email: account.email,
        role: account.role,
        passwordHash: await bcrypt.hash("DemoPassword123", 12),
      });
    await Wallet.updateOne(
      { userId: user._id },
      {
        $setOnInsert: {
          userId: user._id,
          vpa: account.vpa,
          balance: account.balance,
          pinHash: await bcrypt.hash("1234", 12),
        },
      },
      { upsert: true },
    );
    if (user.role === "admin") {
      user.role = "user";
      await user.save();
    }
  }
}
app.use("/api/simulation", simulationRouter);
app.use("/api/notifications", activity);
app.use("/api/admin", admin);
app.use("/api", healthRouter);
app.use("/api/auth", authRouter);
app.use("/api/wallets", walletRouter);
app.use("/api/transactions", transactionRouter);
app.use("/api/beneficiaries", beneficiaryRouter);
app.use("/api/offline", offlineRouter);
app.get("/health", healthCheck);
app.get("/api/accounts", authenticate, async (req, res) => {
  const filter = req.user.role === "admin" ? {} : { _id: req.wallet._id };
  const wallets = await Wallet.find(filter)
    .populate("userId", "fullName role email")
    .sort({ vpa: 1 })
    .lean();
  res.json(wallets.map(safeWallet));
});
app.get("/api/transactions", authenticate, async (req, res) => {
  const filter =
    req.user.role === "admin"
      ? {}
      : {
          $or: [{ senderVpa: req.wallet.vpa }, { receiverVpa: req.wallet.vpa }],
        };
  res.json(await Transaction.find(filter).sort({ _id: -1 }).limit(50).lean());
});
app.get("/api/wallet/:vpa", authenticate, async (req, res) => {
  if (!ownsWallet(req, req.params.vpa))
    return res
      .status(403)
      .json({ error: "You can only view your own wallet." });
  const wallet = await Wallet.findOne({ vpa: req.params.vpa })
    .populate("userId", "fullName email role")
    .lean();
  if (!wallet) return res.status(404).json({ error: "Wallet not found." });
  res.json(safeWallet(wallet));
});
app.post("/api/wallet/topup", authenticate, async (req, res) => {
  const { vpa, amount } = req.body;
  if (!ownsWallet(req, vpa))
    return res
      .status(403)
      .json({ error: "You can only add funds to your own wallet." });
  if (!vpa || !validAmount(amount))
    return res.status(400).json({
      error: "Choose a wallet and enter an amount between ₹1 and ₹10,00,000.",
    });
  const session = await mongoose.startSession();
  try {
    let wallet, transaction;
    await session.withTransaction(async () => {
      wallet = await Wallet.findOneAndUpdate(
        { vpa },
        { $inc: { balance: Number(amount) } },
        { new: true, session },
      );
      if (!wallet) throw new Error("Wallet not found.");
      transaction = (
        await Transaction.create(
          [
            {
              packetHash: `topup:${crypto.randomUUID()}`,
              senderVpa: "meshpay:demo",
              receiverVpa: vpa,
              amount: Number(amount),
              signedAt: new Date(),
              settledAt: new Date(),
              bridgeNodeId: "demo-wallet",
              hopCount: 0,
              status: "SETTLED",
              channel: "TOPUP",
            },
          ],
          { session },
        )
      )[0];
    });
    res.json({
      wallet: {
        id: wallet._id,
        vpa: wallet.vpa,
        balance: wallet.balance,
        currency: wallet.currency,
        status: wallet.status,
      },
      transaction,
    });
    publish("wallet:update", {
      vpa,
      type: "topup",
      transactionId: transaction._id,
    });
  } catch (e) {
    res.status(400).json({ error: e.message });
  } finally {
    await session.endSession();
  }
});
app.post("/api/wallet/transfer", authenticate, async (req, res) => {
  const { senderVpa, receiverVpa, amount, pin } = req.body;
  if (!ownsWallet(req, senderVpa))
    return res
      .status(403)
      .json({ error: "You can only send money from your own wallet." });
  if (
    !senderVpa ||
    !receiverVpa ||
    senderVpa === receiverVpa ||
    !validAmount(amount) ||
    !/^\d{4,8}$/.test(String(pin || ""))
  )
    return res.status(400).json({
      error:
        "Provide different wallets, a positive amount, and a 4–8 digit PIN.",
    });
  const session = await mongoose.startSession();
  try {
    let tx;
    await session.withTransaction(async () => {
      const sender = await Wallet.findOne({ vpa: senderVpa })
        .select("+pinHash")
        .session(session);
      if (!sender) throw new Error("Sender wallet not found.");
      if (!(await bcrypt.compare(String(pin), sender.pinHash)))
        throw new Error("Wallet PIN is incorrect.");
      const receiver = await Wallet.findOne({ vpa: receiverVpa }).session(
        session,
      );
      if (!receiver) throw new Error("Recipient wallet not found.");
      const debited = await Wallet.findOneAndUpdate(
        { vpa: senderVpa, balance: { $gte: Number(amount) } },
        { $inc: { balance: -Number(amount) } },
        { new: true, session },
      );
      const common = {
        packetHash: `online:${crypto.randomUUID()}`,
        senderVpa,
        receiverVpa,
        amount: Number(amount),
        signedAt: new Date(),
        settledAt: new Date(),
        bridgeNodeId: "online-demo",
        hopCount: 0,
        channel: "ONLINE",
      };
      if (!debited) {
        tx = (
          await Transaction.create([{ ...common, status: "REJECTED" }], {
            session,
          })
        )[0];
        return;
      }
      await Wallet.updateOne(
        { vpa: receiverVpa },
        { $inc: { balance: Number(amount) } },
        { session },
      );
      tx = (
        await Transaction.create([{ ...common, status: "SETTLED" }], {
          session,
        })
      )[0];
    });
    if (tx.status === "REJECTED") {
      res
        .status(400)
        .json({ error: "Insufficient demo balance.", transaction: tx });
      publish("wallet:update", {
        senderVpa,
        receiverVpa,
        type: "transfer_rejected",
        transactionId: tx._id,
      });
      return;
    }
    res.json({ transaction: tx });
    publish("wallet:update", {
      senderVpa,
      receiverVpa,
      type: "transfer",
      transactionId: tx._id,
    });
    publish("transaction:settled", {
      senderVpa,
      receiverVpa,
      transactionId: tx._id,
    });
  } catch (e) {
    res.status(400).json({ error: e.message });
  } finally {
    await session.endSession();
  }
});
app.get("/api/beneficiaries/:vpa", authenticate, async (req, res) => {
  if (!ownsWallet(req, req.params.vpa))
    return res
      .status(403)
      .json({ error: "You can only view your own beneficiaries." });
  const owner = await Wallet.findOne({ vpa: req.params.vpa });
  if (!owner) return res.status(404).json({ error: "Wallet not found." });
  res.json(await Beneficiary.find({ ownerWalletId: owner._id }).lean());
});
app.post("/api/beneficiaries", authenticate, async (req, res) => {
  const { ownerVpa, beneficiaryVpa } = req.body;
  if (!ownsWallet(req, ownerVpa))
    return res
      .status(403)
      .json({ error: "You can only edit your own beneficiaries." });
  if (!ownerVpa || !beneficiaryVpa || ownerVpa === beneficiaryVpa)
    return res.status(400).json({ error: "Choose another valid wallet." });
  const [owner, beneficiary] = await Promise.all([
    Wallet.findOne({ vpa: ownerVpa }),
    Wallet.findOne({ vpa: beneficiaryVpa }).populate("userId", "fullName"),
  ]);
  if (!owner || !beneficiary)
    return res.status(404).json({ error: "Wallet not found." });
  const saved = await Beneficiary.findOneAndUpdate(
    { ownerWalletId: owner._id, beneficiaryVpa },
    {
      $setOnInsert: {
        ownerWalletId: owner._id,
        beneficiaryWalletId: beneficiary._id,
        beneficiaryVpa,
        displayName: beneficiary.userId?.fullName || beneficiaryVpa,
        isVerified: true,
      },
    },
    { new: true, upsert: true },
  );
  res.status(201).json({ status: "beneficiary saved", beneficiary: saved });
});
app.post(
  "/api/demo/reset-all",
  authenticate,
  authorize("admin"),
  async (req, res) => {
    await PacketClaim.deleteMany({});
    const demoVpas = demoAccounts.map((account) => account.vpa);
    await Transaction.deleteMany({
      $or: [
        { senderVpa: { $in: demoVpas } },
        { receiverVpa: { $in: demoVpas } },
      ],
    });
    for (const account of demoAccounts) {
      const user = await User.findOne({ email: account.email });
      if (user)
        await Wallet.updateOne(
          { userId: user._id },
          { $set: { balance: account.balance, status: "ACTIVE" } },
        );
    }
    publish("demo_reset");
    res.json({
      status: "demo balances, ledger, mesh and packet claims reset",
      pinHint: "All demo accounts use PIN 1234",
    });
  },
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
