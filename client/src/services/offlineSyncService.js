import {
  getOfflinePayments,
  markExpiredPayments,
  recoverInterruptedSyncs,
  updateOfflinePayment,
} from "./offlinePaymentStore.js";

const FINAL = new Set([
  "SETTLED",
  "DUPLICATE",
  "REJECTED",
  "FAILED",
  "EXPIRED",
]);
const MAX_RETRIES = 5;
const runWithLock = async (ownerUserId, task) => {
  if (!navigator.locks?.request) return task();
  return navigator.locks.request(
    `meshpay-offline-sync:${ownerUserId}`,
    { ifAvailable: true },
    (lock) => (lock ? task() : { attempted: 0, skipped: true }),
  );
};

export async function syncQueuedPayments({
  ownerUserId,
  api,
  authorizationPin,
  onChange,
}) {
  return runWithLock(ownerUserId, async () => {
    let payments = await recoverInterruptedSyncs(ownerUserId);
    payments = await markExpiredPayments(ownerUserId);
    const candidates = payments.filter(
      (payment) =>
        !FINAL.has(payment.status) && payment.retryCount < MAX_RETRIES,
    );
    if (!candidates.length) {
      onChange?.(payments);
      return { attempted: 0, payments };
    }
    if (!/^\d{4,8}$/.test(String(authorizationPin || ""))) {
      await Promise.all(
        candidates.map((payment) =>
          updateOfflinePayment({
            ...payment,
            status: "AUTHORIZATION_REQUIRED",
            lastError:
              "Confirm your wallet PIN after reconnection to synchronize this payment.",
          }),
        ),
      );
      payments = await getOfflinePayments(ownerUserId);
      onChange?.(payments);
      return { attempted: 0, authorizationRequired: true, payments };
    }
    const syncing = await Promise.all(
      candidates.map(async (payment) => {
        const next = {
          ...payment,
          status: "SYNCING",
          lastAttemptAt: new Date().toISOString(),
          syncAttemptId: crypto.randomUUID(),
        };
        await updateOfflinePayment(next);
        return next;
      }),
    );
    onChange?.(await getOfflinePayments(ownerUserId));
    const requestPayments = syncing.map((payment) => ({
      clientTransactionId: payment.clientTransactionId,
      receiverVpa: payment.receiverVpa,
      amount: payment.amount,
      currency: payment.currency,
      createdAt: payment.createdAt,
      expiresAt: payment.expiresAt,
      encryptedPayload: payment.encryptedPayload,
      payloadHash: payment.payloadHash,
      pin: authorizationPin,
    }));
    try {
      const response = await api("/offline/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payments: requestPayments }),
      });
      const byId = new Map(
        response.results.map((item) => [item.clientTransactionId, item]),
      );
      await Promise.all(
        syncing.map(async (payment) => {
          const result = byId.get(payment.clientTransactionId);
          if (!result)
            return updateOfflinePayment({
              ...payment,
              status: "FAILED",
              retryCount: payment.retryCount + 1,
              lastError: "Sync did not return a result.",
              lastAttemptAt: new Date().toISOString(),
            });
          const status =
            result.status === "DUPLICATE" &&
            result.transaction?.status === "SETTLED"
              ? "SETTLED"
              : result.status;
          return updateOfflinePayment({
            ...payment,
            status,
            transactionId:
              result.transactionId ||
              result.transaction?.transactionId ||
              payment.transactionId ||
              null,
            retryCount: result.retryable
              ? payment.retryCount + 1
              : payment.retryCount,
            lastError: result.error || null,
            lastAttemptAt: new Date().toISOString(),
          });
        }),
      );
    } catch (error) {
      const isRetryable =
        !error?.message?.includes("Authentication") &&
        !error?.message?.includes("expired");
      await Promise.all(
        syncing.map((payment) =>
          updateOfflinePayment({
            ...payment,
            status:
              isRetryable && payment.retryCount + 1 < MAX_RETRIES
                ? "QUEUED_OFFLINE"
                : "FAILED",
            retryCount: payment.retryCount + 1,
            lastAttemptAt: new Date().toISOString(),
            lastError: isRetryable
              ? "Sync temporarily failed. We will retry."
              : error.message,
          }),
        ),
      );
    }
    payments = await getOfflinePayments(ownerUserId);
    onChange?.(payments);
    return { attempted: syncing.length, payments };
  });
}
