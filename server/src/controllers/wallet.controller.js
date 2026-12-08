import crypto from "node:crypto";
import mongoose from "mongoose";
import { invalidate, monitor } from "../services/realtime.js";
import { Transaction, Wallet } from "../models/index.js";
import {
  validAmount,
  publicTransaction,
} from "../services/transaction.service.js";

const safeWallet = (wallet) => ({
  id: wallet._id,
  vpa: wallet.vpa,
  balance: wallet.balance,
  currency: wallet.currency,
  status: wallet.status,
  createdAt: wallet.createdAt,
});
export function myWallet(req, res) {
  res.json({ wallet: safeWallet(req.wallet) });
}
export async function validateVpa(req, res) {
  const wallet = await Wallet.findOne({
    vpa: String(req.params.vpa || "").toLowerCase(),
    status: "ACTIVE",
  })
    .populate("userId", "fullName")
    .lean();
  if (!wallet) return res.status(404).json({ error: "UPI ID not found." });
  res.json({
    vpa: wallet.vpa,
    displayName: wallet.userId?.fullName || "MeshPay user",
    isAvailable: true,
  });
}
export async function demoTopup(req, res) {
  const amount = Number(req.body.amount);
  if (!validAmount(amount))
    return res.status(400).json({ error: "Invalid demo top-up amount." });
  try {
    let wallet, transaction;
    await mongoose.connection.transaction(async (session) => {
      wallet = await Wallet.findOneAndUpdate(
        { _id: req.wallet._id, status: "ACTIVE" },
        { $inc: { balance: amount } },
        { new: true, session },
      );
      if (!wallet) throw Error();
      [transaction] = await Transaction.create(
        [
          {
            transactionId: "MP-TOPUP-" + crypto.randomUUID(),
            clientTransactionId: "topup-" + crypto.randomUUID(),
            senderWalletId: wallet._id,
            receiverWalletId: wallet._id,
            senderVpa: "meshpay:simulation",
            receiverVpa: wallet.vpa,
            amount,
            channel: "TOPUP",
            status: "SETTLED",
            settledAt: new Date(),
          },
        ],
        { session },
      );
    });
    invalidate(req.user.id, "wallet:updated");
    monitor();
    res.status(201).json({
      wallet: safeWallet(wallet),
      transaction: publicTransaction(transaction),
      message: "Demo funds added.",
    });
  } catch {
    res.status(409).json({ error: "Demo top-up could not be completed." });
  }
}
export async function balanceHistory(req, res) {
  const rows = await Transaction.find({
    $or: [
      { senderWalletId: req.wallet._id },
      { receiverWalletId: req.wallet._id },
    ],
  })
    .sort({ createdAt: -1 })
    .limit(100);
  res.json({
    wallet: safeWallet(req.wallet),
    history: rows.map(publicTransaction),
  });
}
