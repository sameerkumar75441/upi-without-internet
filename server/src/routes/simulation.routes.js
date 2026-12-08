import { Router } from "express";
import { Notification } from "../models/activity.js";
import { invalidate, monitor } from "../services/realtime.js";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { MeshNode, MeshPacket, MeshDelivery } from "../models/mesh.model.js";
import { authenticate } from "../middleware/authenticate.js";
import { transactionRateLimit } from "../middleware/rateLimit.js";
import {
  encrypt,
  decrypt,
  publicKeyBase64,
  sha256,
} from "../services/crypto.service.js";
import {
  settleOnlineTransfer,
  validAmount,
} from "../services/transaction.service.js";
import { env } from "../config/env.js";
export const simulationRouter = Router();
simulationRouter.use(authenticate);
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const route = (method, path, fn) =>
  simulationRouter[method](
    path,
    ...(method === "get" ? [] : [transactionRateLimit]),
    async (req, res) => {
      try {
        const data = await fn(req, req.user._id);
        if (method !== "get") {
          invalidate(req.user.id, "mesh:updated");
          monitor();
        }
        res.json(data);
      } catch (e) {
        res.status(e.status || (e.code === 11000 ? 409 : 503)).json({
          error: e.status
            ? e.message
            : "Simulation operation could not be completed. Retry with the same identifier.",
        });
      }
    },
  );
const findNode = async (owner, nodeId) =>
  (await MeshNode.findOne({ owner, nodeId })) || fail(404, "Node unavailable.");
const findPacket = async (owner, packetId) =>
  (await MeshPacket.findOne({ owner, packetId }).select("+ciphertext")) ||
  fail(404, "Packet unavailable.");
const live = (p) => {
  if (p.expiresAt <= new Date()) fail(410, "Packet expired.");
};
route("get", "/public-key", async () => ({
  keyId: sha256(publicKeyBase64()),
  publicKey: publicKeyBase64(),
  algorithm: "RSA-OAEP-256",
}));
route("get", "/topology", async (_, owner) => ({
  nodes: await MeshNode.find({ owner }).lean(),
  packets: await MeshPacket.find({ owner })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean(),
  deliveries: await MeshDelivery.find({ owner })
    .sort({ createdAt: -1 })
    .limit(500)
    .lean(),
}));
route("post", "/nodes", async ({ body }, owner) => {
  if (
    !["RELAY", "BRIDGE", "SENDER"].includes(body.type) ||
    typeof body.name !== "string" ||
    !body.name.trim() ||
    body.name.length > 60
  )
    fail(400, "Invalid node.");
  return MeshNode.create({
    owner,
    nodeId: randomUUID(),
    name: body.name.trim(),
    type: body.type,
    internet: body.type === "BRIDGE",
  });
});
route("post", "/nodes/:id/status", async ({ params, body }, owner) => {
  const node = await findNode(owner, params.id);
  if (typeof body.active === "boolean") node.active = body.active;
  if (typeof body.internet === "boolean") node.internet = body.internet;
  return node.save();
});
for (const operation of ["connect", "disconnect"])
  route("post", "/nodes/:id/" + operation, async ({ params, body }, owner) => {
    const source = await findNode(owner, params.id),
      target = await findNode(owner, String(body.target || ""));
    if (source.id === target.id) fail(400, "Choose another node.");
    const op = operation === "connect" ? "$addToSet" : "$pull";
    await MeshNode.updateOne(
      { _id: source._id },
      { [op]: { neighbors: target.nodeId } },
    );
    return { source: source.nodeId, target: target.nodeId, operation };
  });
route("post", "/packets", async ({ body, wallet }, owner) => {
  const node = await findNode(owner, String(body.origin || ""));
  const { clientTransactionId, packetId, receiverVpa, amount } = body;
  if (
    !node.active ||
    node.type !== "SENDER" ||
    !uuid.test(clientTransactionId) ||
    !uuid.test(packetId) ||
    typeof amount !== "number" ||
    !validAmount(amount) ||
    typeof receiverVpa !== "string" ||
    !/^[-a-z0-9._]+@[a-z0-9-]+$/.test(receiverVpa)
  )
    fail(400, "Invalid simulated payment.");
  const expiresAt = new Date(body.expiresAt);
  if (
    !Number.isFinite(+expiresAt) ||
    +expiresAt <= Date.now() ||
    +expiresAt > Date.now() + env.offlinePaymentTtlSeconds * 1000
  )
    fail(410, "Invalid expiry.");
  const intent = {
    owner: String(owner),
    senderVpa: wallet.vpa,
    receiverVpa,
    amount,
    currency: "INR",
    clientTransactionId,
    packetId,
    expiresAt: expiresAt.toISOString(),
  };
  const keyId = body.envelope?.keyId ?? sha256(publicKeyBase64());
  const ciphertext = body.envelope?.ciphertext ?? encrypt(intent),
    purgeAt = new Date(+expiresAt + 7 * 86400000);
  try {
    const sealed = decrypt(ciphertext, keyId);
    if (Object.keys(intent).some((k) => sealed[k] !== intent[k]))
      fail(422, "Payment details differ.");
  } catch {
    fail(422, "Invalid encrypted payment or key.");
  }

  await mongoose.connection.transaction(async (session) => {
    const prior = await MeshPacket.findOne({ clientTransactionId })
      .select("+ciphertext")
      .session(session);
    if (prior) {
      if (
        String(prior.owner) !== String(owner) ||
        JSON.stringify(decrypt(prior.ciphertext, prior.keyId)) !==
          JSON.stringify(intent)
      )
        fail(409, "Payment identifier conflict.");
      return;
    }
    await MeshPacket.create(
      [
        {
          owner,
          origin: node.nodeId,
          packetId,
          clientTransactionId,
          ciphertext,
          hash: sha256(ciphertext),
          keyId,
          expiresAt,
          purgeAt,
          status: "RECEIVED",
          maxHops: 8,
        },
      ],
      { session },
    );
    await MeshDelivery.create(
      [{ owner, nodeId: node.nodeId, packetId, path: [node.nodeId], purgeAt }],
      { session },
    );
  });
  return { packetId, clientTransactionId };
});
route("post", "/packets/:id/forward", async ({ params }, owner) => {
  const p = await findPacket(owner, params.id);
  live(p);
  if (!["RECEIVED", "FORWARDED"].includes(p.status))
    return { status: p.status };
  const deliveries = await MeshDelivery.find({
    owner,
    packetId: p.packetId,
  }).limit(128);
  let forwarded = 0;
  for (const d of deliveries) {
    if (d.path.length > p.maxHops) continue;
    const node = await findNode(owner, d.nodeId);
    if (!node.active) continue;
    const neighbors = await MeshNode.find({
      owner,
      active: true,
      nodeId: { $in: node.neighbors, $nin: d.path },
    }).limit(8);
    for (const n of neighbors) {
      live(p);
      const added = await MeshDelivery.updateOne(
        { nodeId: n.nodeId, packetId: p.packetId },
        {
          $setOnInsert: {
            owner,
            path: [...d.path, n.nodeId],
            purgeAt: p.purgeAt,
          },
        },
        { upsert: true },
      );
      forwarded += added.upsertedCount;
    }
  }
  if (forwarded)
    await MeshPacket.updateOne(
      { _id: p._id, status: "RECEIVED" },
      { $set: { status: "FORWARDED" } },
    );
  return { forwarded };
});
route("post", "/bridge/upload", async ({ body }, owner) => {
  const bridge = await findNode(owner, String(body.bridge || "")),
    p = await findPacket(owner, String(body.packetId || ""));
  live(p);
  if (
    bridge.type !== "BRIDGE" ||
    !bridge.active ||
    !bridge.internet ||
    !(await MeshDelivery.exists({
      owner,
      nodeId: bridge.nodeId,
      packetId: p.packetId,
    }))
  )
    fail(403, "Connected bridge delivery required.");
  if (
    sha256(p.ciphertext) !== p.hash ||
    decrypt(p.ciphertext, p.keyId).owner !== String(owner)
  )
    fail(422, "Invalid packet.");
  await MeshPacket.updateOne(
    { _id: p._id, status: { $in: ["RECEIVED", "FORWARDED"] } },
    { $set: { bridge: bridge.nodeId, status: "PENDING_AUTHORIZATION" } },
  );
  if (["FORWARDED", "RECEIVED", "PENDING_AUTHORIZATION"].includes(p.status))
    await Notification.updateOne(
      { userId: owner, eventId: "bridge:" + p.packetId },
      {
        $setOnInsert: {
          type: "PAYMENT_AUTHORIZATION_REQUIRED",
          message: "Mesh packet delivered. Confirm your wallet PIN.",
        },
      },
      { upsert: true },
    );
  return { status: (await findPacket(owner, p.packetId)).status };
});
route(
  "post",
  "/packets/:id/confirm",
  async ({ params, body, wallet }, owner) => {
    const p = await findPacket(owner, params.id);
    if (p.status === "SETTLED")
      return { status: p.status, transactionId: p.transactionId };
    live(p);
    if (p.status !== "PENDING_AUTHORIZATION")
      fail(409, "Bridge upload required.");
    const intent = decrypt(p.ciphertext, p.keyId);
    if (
      intent.owner !== String(owner) ||
      intent.senderVpa !== wallet.vpa ||
      intent.clientTransactionId !== p.clientTransactionId
    )
      fail(403, "Sender mismatch.");
    const result = await settleOnlineTransfer({
      ...intent,
      senderWallet: wallet,
      pin: body.pin,
      channel: "OFFLINE_MESH",
      expiresAt: p.expiresAt,
    });
    if (result.error) fail(result.status, result.error);
    p.status = "SETTLED";
    p.transactionId = result.transaction.transactionId;
    await p.save();
    return { status: p.status, transactionId: p.transactionId };
  },
);
