const DB_NAME = "meshpay-offline-payments";
const DB_VERSION = 2;
const PAYMENT_STORE = "offlinePayments";
const META_STORE = "offlinePaymentMeta";

const request = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error || new Error("IndexedDB operation failed."));
  });

function openDatabase() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      const payments = db.objectStoreNames.contains(PAYMENT_STORE)
        ? open.transaction.objectStore(PAYMENT_STORE)
        : db.createObjectStore(PAYMENT_STORE, { keyPath: "localId" });
      if (!payments.indexNames.contains("ownerVpa"))
        payments.createIndex("ownerVpa", "ownerVpa", { unique: false });
      if (!payments.indexNames.contains("ownerUserId"))
        payments.createIndex("ownerUserId", "ownerUserId", { unique: false });
      if (!payments.indexNames.contains("clientTransactionId"))
        payments.createIndex("clientTransactionId", "clientTransactionId", {
          unique: true,
        });
      if (!payments.indexNames.contains("status"))
        payments.createIndex("status", "status", { unique: false });
      if (!db.objectStoreNames.contains(META_STORE))
        db.createObjectStore(META_STORE, { keyPath: "key" });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () =>
      reject(open.error || new Error("Could not open local payment storage."));
  });
}

async function withStore(name, mode, operation) {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(name, mode);
    const result = await operation(transaction.objectStore(name));
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    return result;
  } finally {
    db.close();
  }
}

async function deviceKey() {
  const stored = await withStore(META_STORE, "readonly", (store) =>
    request(store.get("device-encryption-key")),
  );
  if (stored?.value) return stored.value;
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  await withStore(META_STORE, "readwrite", (store) =>
    request(store.put({ key: "device-encryption-key", value: key })),
  );
  return key;
}

const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value) =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

export async function sha256Hex(value) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function encryptOfflinePayload(payload) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await deviceKey(),
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  return `${toBase64(iv)}.${toBase64(new Uint8Array(encrypted))}`;
}

export async function decryptOfflinePayload(ciphertext) {
  const [iv, encrypted] = String(ciphertext || "").split(".");
  if (!iv || !encrypted)
    throw new Error("Protected offline payment data is invalid.");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(iv) },
    await deviceKey(),
    fromBase64(encrypted),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

export async function addOfflinePayment(payment) {
  await withStore(PAYMENT_STORE, "readwrite", (store) =>
    request(store.add(payment)),
  );
  return payment;
}
export async function getOfflinePayment(localId) {
  return withStore(PAYMENT_STORE, "readonly", (store) =>
    request(store.get(localId)),
  );
}
export async function updateOfflinePayment(payment) {
  await withStore(PAYMENT_STORE, "readwrite", (store) =>
    request(store.put(payment)),
  );
  return payment;
}
export async function deleteOfflinePayment(localId) {
  await withStore(PAYMENT_STORE, "readwrite", (store) =>
    request(store.delete(localId)),
  );
}
export async function getOfflinePayments(ownerUserId) {
  const rows = await withStore(PAYMENT_STORE, "readonly", (store) =>
    request(store.index("ownerUserId").getAll(ownerUserId)),
  );
  return rows.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
}

export async function markExpiredPayments(ownerUserId, now = Date.now()) {
  const payments = await getOfflinePayments(ownerUserId);
  const changed = payments.filter(
    (payment) =>
      new Date(payment.expiresAt).valueOf() <= now &&
      !["SETTLED", "DUPLICATE", "REJECTED", "FAILED", "EXPIRED"].includes(
        payment.status,
      ),
  );
  await Promise.all(
    changed.map((payment) =>
      updateOfflinePayment({
        ...payment,
        status: "EXPIRED",
        lastError: "This offline payment expired before synchronization.",
      }),
    ),
  );
  return getOfflinePayments(ownerUserId);
}

export async function recoverInterruptedSyncs(ownerUserId) {
  const payments = await getOfflinePayments(ownerUserId);
  const interrupted = payments.filter(
    (payment) => payment.status === "SYNCING",
  );
  await Promise.all(
    interrupted.map((payment) =>
      updateOfflinePayment({
        ...payment,
        status: "QUEUED_OFFLINE",
        lastError:
          "Previous synchronization was interrupted. It is ready to retry.",
      }),
    ),
  );
  return getOfflinePayments(ownerUserId);
}
