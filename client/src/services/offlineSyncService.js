import { decryptOfflinePayload, getOfflinePayments, markExpiredPayments, updateOfflinePayment } from "./offlinePaymentStore.js";

const FINAL = new Set(["SETTLED", "DUPLICATE", "REJECTED", "FAILED", "EXPIRED"]);
const MAX_RETRIES = 5;
const retryableStatus = status => status >= 500 || status === 408 || status === 429;

export async function syncQueuedPayments({ ownerVpa, api, onChange }) {
  let payments = await markExpiredPayments(ownerVpa);
  const candidates = payments.filter(payment => !FINAL.has(payment.status) && payment.retryCount < MAX_RETRIES);
  if (!candidates.length) { onChange?.(payments); return { attempted: 0, payments }; }
  const syncing = await Promise.all(candidates.map(async payment => {
    const next = { ...payment, status: "SYNCING", lastAttemptAt: new Date().toISOString(), syncAttemptId: crypto.randomUUID() };
    await updateOfflinePayment(next); return next;
  }));
  onChange?.(await getOfflinePayments(ownerVpa));
  let requestPayments;
  try {
    requestPayments = await Promise.all(syncing.map(async payment => ({
      clientTransactionId: payment.clientTransactionId, receiverVpa: payment.receiverVpa, amount: payment.amount, currency: payment.currency,
      createdAt: payment.createdAt, expiresAt: payment.expiresAt, encryptedPayload: payment.encryptedPayload, payloadHash: payment.payloadHash,
      pin: (await decryptOfflinePayload(payment.encryptedPayload)).pin,
    })));
  } catch (error) {
    await Promise.all(syncing.map(payment => updateOfflinePayment({ ...payment, status: "FAILED", lastError: "Protected payment data could not be read.", retryCount: MAX_RETRIES })));
    payments = await getOfflinePayments(ownerVpa); onChange?.(payments); return { attempted: syncing.length, payments, error };
  }
  try {
    const response = await api("/offline/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ payments: requestPayments }) });
    const byId = new Map(response.results.map(item => [item.clientTransactionId, item]));
    await Promise.all(syncing.map(async payment => {
      const result = byId.get(payment.clientTransactionId);
      if (!result) return updateOfflinePayment({ ...payment, status: "FAILED", retryCount: payment.retryCount + 1, lastError: "Sync did not return a result.", lastAttemptAt: new Date().toISOString() });
      const status = result.status === "DUPLICATE" && result.transaction?.status === "SETTLED" ? "SETTLED" : result.status;
      return updateOfflinePayment({ ...payment, status, transactionId: result.transactionId || result.transaction?.transactionId || payment.transactionId || null, retryCount: result.retryable ? payment.retryCount + 1 : payment.retryCount, lastError: result.error || null, lastAttemptAt: new Date().toISOString() });
    }));
  } catch (error) {
    const isRetryable = !error?.message?.includes("Authentication") && !error?.message?.includes("expired");
    await Promise.all(syncing.map(payment => updateOfflinePayment({ ...payment, status: isRetryable && payment.retryCount + 1 < MAX_RETRIES ? "QUEUED_OFFLINE" : "FAILED", retryCount: payment.retryCount + 1, lastAttemptAt: new Date().toISOString(), lastError: isRetryable ? "Sync temporarily failed. We will retry." : error.message })));
  }
  payments = await getOfflinePayments(ownerVpa); onChange?.(payments);
  return { attempted: syncing.length, payments };
}
