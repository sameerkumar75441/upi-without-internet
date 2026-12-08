import crypto from "node:crypto";

const RSA_BYTES = 256;
const IV_BYTES = 12;
let keyPair;
const retired = new Map();
function loadRetiredKeys() {
  retired.clear();
  for (const encoded of (process.env.MESH_PREVIOUS_RSA_KEYS || "")
    .split(",")
    .filter(Boolean)) {
    const key = crypto.createPrivateKey(Buffer.from(encoded, "base64"));
    retired.set(
      sha256(
        Buffer.from(
          crypto.createPublicKey(key).export({ type: "spki", format: "pem" }),
        ).toString("base64"),
      ),
      key,
    );
  }
}

export function initialiseKeys() {
  loadRetiredKeys();
  const privateKeyBase64 = process.env.MESH_RSA_PRIVATE_KEY_BASE64;
  if (privateKeyBase64) {
    const privateKey = Buffer.from(privateKeyBase64, "base64").toString("utf8");
    keyPair = {
      privateKey,
      publicKey: crypto
        .createPublicKey(privateKey)
        .export({ type: "spki", format: "pem" }),
    };
    return;
  }
  if (process.env.NODE_ENV === "production")
    throw new Error(
      "MESH_RSA_PRIVATE_KEY_BASE64 must be configured in production.",
    );
  keyPair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

export function publicKeyBase64() {
  return Buffer.from(keyPair.publicKey).toString("base64");
}

export function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function encrypt(instruction) {
  const aesKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", aesKey, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(instruction), "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const wrapped = crypto.publicEncrypt(
    {
      key: keyPair.publicKey,
      oaepHash: "sha256",
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
    },
    aesKey,
  );
  return Buffer.concat([wrapped, iv, encrypted]).toString("base64");
}

export function decrypt(ciphertext, keyId = sha256(publicKeyBase64())) {
  const data = Buffer.from(ciphertext, "base64");
  if (data.length <= RSA_BYTES + IV_BYTES + 16)
    throw new Error("ciphertext_too_short");
  const key =
    keyId === sha256(publicKeyBase64())
      ? keyPair.privateKey
      : retired.get(keyId);
  if (!key) throw new Error("unknown_key");
  const aesKey = crypto.privateDecrypt(
    {
      key,
      oaepHash: "sha256",
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
    },
    data.subarray(0, RSA_BYTES),
  );
  const iv = data.subarray(RSA_BYTES, RSA_BYTES + IV_BYTES);
  const encryptedAndTag = data.subarray(RSA_BYTES + IV_BYTES);
  const decipher = crypto.createDecipheriv("aes-256-gcm", aesKey, iv);
  decipher.setAuthTag(encryptedAndTag.subarray(-16));
  return JSON.parse(
    Buffer.concat([
      decipher.update(encryptedAndTag.subarray(0, -16)),
      decipher.final(),
    ]).toString("utf8"),
  );
}
