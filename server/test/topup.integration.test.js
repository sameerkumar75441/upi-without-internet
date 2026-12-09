import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { Wallet, Transaction } from "../src/models/index.js";
import { demoTopup } from "../src/controllers/wallet.controller.js";
import { env } from "../src/config/env.js";

test(
  "consecutive top-ups settle with the legacy unique packetHash index",
  {
    skip: process.env.MESH_INTEGRATION !== "1",
  },
  async (t) => {
    const dbName = "tu_" + randomUUID().replaceAll("-", "");
    await mongoose.connect(env.mongodbUri, {
      dbName,
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 12000,
    });
    t.after(async () => {
      if (mongoose.connection.name === dbName)
        await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    });
    const ledger = mongoose.connection.db.collection(
      Transaction.collection.name,
    );
    await ledger.createIndex({ packetHash: 1 }, { unique: true });
    await ledger.insertOne({ transactionId: "old-entry" });
    const userId = new mongoose.Types.ObjectId();
    const wallet = await Wallet.create({
      userId,
      vpa: "test@demo",
      pinHash: "unused",
      balance: 0,
    });
    for (const expected of [25, 50]) {
      const res = {
        status(code) {
          this.code = code;
          return this;
        },
        json(data) {
          this.data = data;
        },
      };
      await demoTopup(
        { wallet, user: { id: userId }, body: { amount: 25 } },
        res,
      );
      assert.equal(res.code, 201);
      assert.equal(res.data.wallet.balance, expected);
    }
    assert.equal(await Transaction.countDocuments({ channel: "TOPUP" }), 2);
  },
);
