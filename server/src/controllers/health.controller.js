import { publicKeyBase64 } from "../services/crypto.service.js";

export function healthCheck(_req, res) {
  res.status(200).json({
    status: "ok",
    service: "upi-offline-mesh-api",
    timestamp: new Date().toISOString(),
  });
}

export function serverKey(_req, res) {
  res.json({
    publicKey: publicKeyBase64(),
    algorithm: "RSA-2048 / OAEP-SHA256",
    hybridScheme: "RSA-OAEP encrypts an AES-256-GCM session key",
  });
}
