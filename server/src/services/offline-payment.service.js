import crypto from "node:crypto";
import { env } from "../config/env.js";
import { settleOnlineTransfer } from "./transaction.service.js";

const vpaPattern = /^[a-z0-9][a-z0-9._-]{1,30}@[a-z][a-z0-9-]{1,30}$/;

export const canonicalPaymentIntent = ({
  clientTransactionId,
  receiverVpa,
  amount,
  currency,
  createdAt,
  expiresAt,
}) =>
  JSON.stringify({
    amount: Number(amount),
    clientTransactionId: String(clientTransactionId || ""),
    createdAt: new Date(createdAt).toISOString(),
    currency: String(currency || "INR"),
    expiresAt: new Date(expiresAt).toISOString(),
    receiverVpa: String(receiverVpa || "").toLowerCase(),
  });

export const paymentIntentHash = (payment) =>
  crypto
    .createHash("sha256")
    .update(canonicalPaymentIntent(payment))
    .digest("hex");

export function validateOfflinePayment(payment) {
  if (!payment || typeof payment !== "object") return "Invalid queued payment.";
  if (!/^[0-9a-f-]{16,80}$/i.test(String(payment.clientTransactionId || "")))
    return "Invalid payment identifier.";
  if (!vpaPattern.test(String(payment.receiverVpa || "").toLowerCase()))
    return "Receiver VPA was not found.";
  if (String(payment.currency || "INR") !== "INR")
    return "Only INR demo payments are supported.";
  const createdAt = new Date(payment.createdAt),
    expiresAt = new Date(payment.expiresAt);
  if (Number.isNaN(createdAt.valueOf()) || Number.isNaN(expiresAt.valueOf()))
    return "Invalid payment timestamps.";
  if (expiresAt <= new Date())
    return "This offline payment expired before synchronization.";
  if (
    expiresAt - createdAt >
    env.offlinePaymentTtlSeconds * 1000 + 5 * 60 * 1000
  )
    return "Offline payment expiry is invalid.";
  if (
    typeof payment.encryptedPayload !== "string" ||
    payment.encryptedPayload.length < 24
  )
    return "Invalid protected payment payload.";
  if (
    !/^[a-f0-9]{64}$/i.test(String(payment.payloadHash || "")) ||
    paymentIntentHash(payment) !== payment.payloadHash
  )
    return "Payment integrity verification failed.";
  return null;
}

export async function settleOfflinePayment({ senderWallet, payment }) {
  const invalid = validateOfflinePayment(payment);
  if (invalid)
    return {
      error: invalid,
      status: invalid.includes("expired") ? 400 : 422,
      code: invalid.includes("expired")
        ? "PAYMENT_EXPIRED"
        : "INVALID_OFFLINE_PAYMENT",
    };
  if (!/^\d{4,8}$/.test(String(payment.pin || "")))
    return {
      error:
        "Payment authorization is required to synchronize this queued payment.",
      status: 401,
      code: "PIN_REQUIRED",
    };
  return settleOnlineTransfer({
    expiresAt: payment.expiresAt,
    senderWallet,
    receiverVpa: payment.receiverVpa,
    amount: payment.amount,
    pin: payment.pin,
    clientTransactionId: payment.clientTransactionId,
    channel: "OFFLINE",
  });
}
