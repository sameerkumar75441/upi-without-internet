import crypto from "node:crypto";
export function replayResult(transaction, senderWallet, receiverVpa, amount) {
  if (
    String(transaction.senderWalletId) !== String(senderWallet._id) ||
    transaction.receiverVpa !== String(receiverVpa).toLowerCase() ||
    transaction.amount !== Number(amount)
  ) {
    return {
      error: "Payment identifier already used.",
      status: 409,
      code: "INTENT_CONFLICT",
    };
  }
  return { transaction, duplicate: true };
}
import { Notification } from "../models/activity.js";
import { invalidate, monitor } from "./realtime.js";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { Transaction, Wallet } from "../models/index.js";

export const validAmount = (value) =>
  Number.isFinite(Number(value)) &&
  Number(value) > 0 &&
  Number(value) <= 1000000;
export const publicTransaction = (transaction) => ({
  id: transaction._id,
  transactionId: transaction.transactionId,
  clientTransactionId: transaction.clientTransactionId,
  senderVpa: transaction.senderVpa,
  receiverVpa: transaction.receiverVpa,
  amount: transaction.amount,
  currency: "INR",
  channel: transaction.channel,
  status: transaction.status,
  failureCode: transaction.failureCode,
  failureReason: transaction.failureReason,
  initiatedAt: transaction.initiatedAt,
  settledAt: transaction.settledAt,
  createdAt: transaction.createdAt,
});

const nextTransactionId = () =>
  `MP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

export async function settleOnlineTransfer({
  senderWallet,
  receiverVpa,
  amount,
  pin,
  clientTransactionId,
  channel = "ONLINE",
  expiresAt,
}) {
  if (!validAmount(amount))
    return { error: "Enter an amount between ₹1 and ₹10,00,000.", status: 400 };
  if (!/^[0-9a-f-]{16,80}$/i.test(String(clientTransactionId || "")))
    return { error: "A valid client transaction ID is required.", status: 400 };

  const existing = await Transaction.findOne({ clientTransactionId });
  if (existing)
    return replayResult(existing, senderWallet, receiverVpa, amount);
  const sender = await Wallet.findById(senderWallet._id).select("+pinHash");
  if (!sender || sender.status !== "ACTIVE")
    return { error: "Sender wallet is unavailable.", status: 403 };
  if (!(await bcrypt.compare(String(pin || ""), sender.pinHash)))
    return { error: "Wallet PIN is incorrect.", status: 401 };
  const receiver = await Wallet.findOne({
    vpa: String(receiverVpa || "").toLowerCase(),
  });
  if (!receiver || receiver.status !== "ACTIVE")
    return {
      error: "Recipient UPI ID is invalid or unavailable.",
      status: 404,
    };
  if (sender._id.equals(receiver._id))
    return {
      error: "You cannot send demo money to your own wallet.",
      status: 400,
    };

  const session = await mongoose.startSession();
  try {
    let transaction,
      duplicate = false;
    await session.withTransaction(async () => {
      const existingWithinSession = await Transaction.findOne({
        clientTransactionId,
      }).session(session);
      if (expiresAt && new Date(expiresAt).getTime() <= Date.now())
        throw Object.assign(new Error("Payment expired."), {
          status: 410,
          code: "PAYMENT_EXPIRED",
        });
      if (existingWithinSession) {
        transaction = existingWithinSession;
        duplicate = true;
        return;
      }
      const debited = await Wallet.findOneAndUpdate(
        {
          _id: sender._id,
          status: "ACTIVE",
          balance: { $gte: Number(amount) },
        },
        { $inc: { balance: -Number(amount) } },
        { new: true, session },
      );
      if (!debited)
        throw Object.assign(new Error("Insufficient demo balance."), {
          status: 400,
          code: "INSUFFICIENT_BALANCE",
        });
      const credited = await Wallet.findOneAndUpdate(
        { _id: receiver._id, status: "ACTIVE" },
        { $inc: { balance: Number(amount) } },
        { new: true, session },
      );
      if (!credited)
        throw Object.assign(new Error("Recipient wallet is unavailable."), {
          status: 409,
          code: "RECIPIENT_UNAVAILABLE",
        });
      transaction = await Transaction.create(
        [
          {
            transactionId: nextTransactionId(),
            clientTransactionId,
            senderWalletId: sender._id,
            receiverWalletId: receiver._id,
            senderVpa: sender.vpa,
            receiverVpa: receiver.vpa,
            amount: Number(amount),
            channel,
            status: "SETTLED",
            initiatedAt: new Date(),
            settledAt: new Date(),
          },
        ],
        { session },
      ).then((rows) => rows[0]);
      await Notification.insertMany(
        [
          [sender, "PAYMENT_SENT"],
          [receiver, "PAYMENT_RECEIVED"],
        ].map(([wallet, type]) => ({
          userId: wallet.userId,
          eventId: transaction.transactionId,
          type,
          message:
            (type === "PAYMENT_SENT" ? "Sent" : "Received") +
            " ₹" +
            Number(amount),
          transactionId: transaction.transactionId,
        })),
        { session },
      );
    });
    if (!duplicate) {
      invalidate(sender.userId, "payment:settled", transaction.transactionId);
      invalidate(
        receiver.userId,
        "payment:received",
        transaction.transactionId,
      );
      monitor();
    }
    return duplicate
      ? replayResult(transaction, senderWallet, receiverVpa, amount)
      : { transaction, duplicate };
  } catch (error) {
    if (error?.code === 11000) {
      const duplicate = await Transaction.findOne({ clientTransactionId });
      if (duplicate)
        return replayResult(duplicate, senderWallet, receiverVpa, amount);
    }
    return {
      error: error.status ? error.message : "Transfer could not be completed.",
      status: error.status || 500,
      code: error.status ? error.code : "SETTLEMENT_FAILED",
    };
  } finally {
    await session.endSession();
  }
}
