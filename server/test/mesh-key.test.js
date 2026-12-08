import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  initialiseKeys,
  publicKeyBase64,
  sha256,
  decrypt,
} from "../src/services/crypto.service.js";
import { sealMeshIntent } from "../../client/src/services/meshEnvelope.js";
const privateKey = () =>
  Buffer.from(
    crypto
      .generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" }),
  ).toString("base64");
test("Web Crypto packet survives restart and RSA rotation", async () => {
  const first = privateKey();
  process.env.MESH_RSA_PRIVATE_KEY_BASE64 = first;
  initialiseKeys();
  const publicKey = publicKeyBase64(),
    keyId = sha256(publicKey);
  globalThis.localStorage = {
    getItem: () => JSON.stringify({ publicKey, keyId }),
  };
  const intent = { clientTransactionId: crypto.randomUUID(), amount: 12 };
  const envelope = await sealMeshIntent(intent);
  initialiseKeys();
  assert.deepEqual(decrypt(envelope.ciphertext, keyId), intent);
  process.env.MESH_PREVIOUS_RSA_KEYS = first;
  process.env.MESH_RSA_PRIVATE_KEY_BASE64 = privateKey();
  initialiseKeys();
  assert.deepEqual(decrypt(envelope.ciphertext, keyId), intent);
  assert.throws(() => decrypt(envelope.ciphertext, "unknown"));
  const modified = Buffer.from(envelope.ciphertext, "base64");
  modified[modified.length - 1] ^= 1;
  assert.throws(() => decrypt(modified.toString("base64"), keyId));
});
