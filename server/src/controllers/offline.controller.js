import { env } from "../config/env.js";
import { publicTransaction } from "../services/transaction.service.js";
import { settleOfflinePayment } from "../services/offline-payment.service.js";

const permanentCodes = new Set(["PAYMENT_EXPIRED", "INVALID_OFFLINE_PAYMENT", "INSUFFICIENT_BALANCE", "RECIPIENT_UNAVAILABLE", "SETTLEMENT_FAILED"]);

export async function syncOfflinePayments(req, res) {
  const payments = Array.isArray(req.body?.payments) ? req.body.payments : null;
  if (!payments || payments.length === 0 || payments.length > env.offlineSyncBatchLimit) {
    return res.status(400).json({ error: `Provide between 1 and ${env.offlineSyncBatchLimit} queued payments.` });
  }
  const results = [];
  for (const payment of payments) {
    try {
      const result = await settleOfflinePayment({ senderWallet: req.wallet, payment });
      if (result.error) {
        results.push({ clientTransactionId: payment?.clientTransactionId || null, status: permanentCodes.has(result.code) ? "REJECTED" : "FAILED", failureCode: result.code || "SYNC_FAILED", error: result.error, retryable: !permanentCodes.has(result.code) && result.status >= 500 });
        continue;
      }
      results.push({ clientTransactionId: payment.clientTransactionId, status: result.duplicate ? "DUPLICATE" : result.transaction.status, transactionId: result.transaction.transactionId, transaction: publicTransaction(result.transaction), duplicate: Boolean(result.duplicate), retryable: false });
    } catch {
      results.push({ clientTransactionId: payment?.clientTransactionId || null, status: "FAILED", failureCode: "TEMPORARY_SYNC_FAILURE", error: "Sync temporarily failed. We will retry.", retryable: true });
    }
  }
  res.json({ results });
}
