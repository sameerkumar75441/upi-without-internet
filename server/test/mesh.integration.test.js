import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import express from "express";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { simulationRouter } from "../src/routes/simulation.routes.js";
import { User, Wallet, Transaction } from "../src/models/index.js";
import {
  MeshNode,
  MeshDelivery,
  MeshPacket,
} from "../src/models/mesh.model.js";
import { initialiseKeys } from "../src/services/crypto.service.js";
import { env } from "../src/config/env.js";
import {
  settleOfflinePayment,
  paymentIntentHash,
} from "../src/services/offline-payment.service.js";
test(
  "relay persistence, bridge authorization and concurrent direct settlement",
  { skip: process.env.MESH_INTEGRATION !== "1" },
  async (t) => {
    const dbName = "mesh_" + randomUUID().replaceAll("-", "");
    await mongoose.connect(env.mongodbUri, {
      dbName,
      serverSelectionTimeoutMS: 7000,
    });
    t.after(async () => {
      if (mongoose.connection.name === dbName)
        await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    });
    await Promise.all(
      [User, Wallet, Transaction, MeshNode, MeshDelivery, MeshPacket].map((m) =>
        m.init(),
      ),
    );
    initialiseKeys();
    const wallets = [];
    for (const name of ["alice", "bob"]) {
      const user = await User.create({
        fullName: name,
        email: name + "@example.test",
        passwordHash: "unused",
      });
      wallets.push(
        await Wallet.create({
          userId: user.id,
          vpa: name + "@demo",
          balance: 100,
          pinHash: await bcrypt.hash("1234", 4),
        }),
      );
    }
    const app = express();
    app.use(express.json());
    app.use(simulationRouter);
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    async function post(path, body, user = 0) {
      const token = jwt.sign(
        { sub: wallets[user].userId },
        env.jwtAccessSecret,
      );
      const r = await fetch(
        "http://127.0.0.1:" + server.address().port + path,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        },
      );
      return { status: r.status, ...(await r.json()) };
    }
    const nodes = [];
    for (const type of ["SENDER", "RELAY", "RELAY", "BRIDGE", "BRIDGE"])
      nodes.push(
        await MeshNode.create({
          owner: wallets[0].userId,
          nodeId: randomUUID(),
          name: type,
          type,
          internet: type === "BRIDGE",
        }),
      );
    for (const [a, b] of [
      [0, 1],
      [1, 2],
      [2, 1],
      [2, 3],
      [2, 4],
    ])
      await MeshNode.updateOne(
        { _id: nodes[a].id },
        { $addToSet: { neighbors: nodes[b].nodeId } },
      );
    const id = randomUUID(),
      intent = {
        clientTransactionId: randomUUID(),
        amount: 12,
        receiverVpa: "bob@demo",
        currency: "INR",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      };
    assert.equal(
      (
        await post("/packets", {
          ...intent,
          origin: nodes[0].nodeId,
          packetId: id,
        })
      ).status,
      200,
    );
    for (let i = 0; i < 3; i++)
      assert.equal((await post("/packets/" + id + "/forward", {})).status, 200);
    assert.equal(await MeshDelivery.countDocuments({ packetId: id }), 5);
    const upload = (bridge) => ({ bridge: bridge.nodeId, packetId: id });
    assert.equal(
      (await post("/bridge/upload", upload(nodes[3]), 1)).status,
      404,
    );
    for (const bridge of nodes.slice(3))
      assert.equal(
        (await post("/bridge/upload", upload(bridge))).status,
        "PENDING_AUTHORIZATION",
      );
    const payment = {
      ...intent,
      encryptedPayload: "test-protected-payload-for-direct-sync",
      pin: "1234",
      payloadHash: paymentIntentHash(intent),
    };
    const results = await Promise.all([
      post("/packets/" + id + "/confirm", { pin: "1234" }),
      settleOfflinePayment({ senderWallet: wallets[0], payment }),
    ]);
    assert.equal(results[0].status, "SETTLED");
    assert.equal(
      results[1].transaction.transactionId,
      results[0].transactionId,
    );
    assert.equal(await Transaction.countDocuments(), 1);
    assert.deepEqual(
      await Promise.all(
        wallets.map(async (w) => (await Wallet.findById(w.id)).balance),
      ),
      [88, 112],
    );
  },
);
