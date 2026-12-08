import { Router } from "express";
import mongoose from "mongoose";
import { authenticate } from "../middleware/authenticate.js";
import { authorize } from "../middleware/authorize.js";
import { transactionRateLimit } from "../middleware/rateLimit.js";
import { Notification, AuditLog } from "../models/activity.js";
import { User, Wallet, Transaction, RefreshToken } from "../models/index.js";
import { MeshNode, MeshPacket, MeshDelivery } from "../models/mesh.model.js";
import { invalidate, disconnectUser, monitor } from "../services/realtime.js";
export const activity = Router(),
  admin = Router();
activity.use(authenticate);
admin.use(authenticate, authorize("admin"));
const run = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (e) {
    res.status(e.status || 400).json({
      error: e.status ? e.message : "Request could not be completed.",
    });
  }
};
const fail = (status, msg) => {
  throw Object.assign(new Error(msg), { status });
};
async function list(Model, filter, req) {
  const page = Math.max(1, Math.min(10000, parseInt(req.query.page) || 1)),
    limit = 25;
  const [items, total] = await Promise.all([
    Model.find(filter)
      .sort({ _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Model.countDocuments(filter),
  ]);
  return { items, total, page };
}
activity.get(
  "/",
  run((req) =>
    list(
      Notification,
      {
        userId: req.user.id,
        ...(req.query.unread === "true" ? { readAt: null } : {}),
        ...(req.query.type ? { type: String(req.query.type) } : {}),
      },
      req,
    ),
  ),
);
activity.get(
  "/unread-count",
  run(async (req) => ({
    count: await Notification.countDocuments({
      userId: req.user.id,
      readAt: null,
    }),
  })),
);
activity.patch(
  "/read-all",
  run(async (req) => {
    await Notification.updateMany(
      { userId: req.user.id, readAt: null },
      { readAt: new Date() },
    );
    invalidate(req.user.id);
    return { ok: true };
  }),
);
for (const method of ["patch", "delete"])
  activity[method](
    method === "patch" ? "/:id/read" : "/:id",
    run(async (req) => {
      const filter = { _id: req.params.id, userId: req.user.id };
      const row =
        method === "patch"
          ? await Notification.findOneAndUpdate(filter, { readAt: new Date() })
          : await Notification.findOneAndDelete(filter);
      if (!row) fail(404, "Notification unavailable.");
      invalidate(req.user.id);
      return { ok: true };
    }),
  );
const resources = {
  users: User,
  wallets: Wallet,
  transactions: Transaction,
  "mesh/nodes": MeshNode,
  "mesh/packets": MeshPacket,
  "mesh/deliveries": MeshDelivery,
  "audit-logs": AuditLog,
};
for (const [resource, Model] of Object.entries(resources)) {
  admin.get(
    "/" + resource,
    run((req) => {
      const filter = {};
      for (const key of [
        "status",
        "channel",
        "senderVpa",
        "receiverVpa",
        "transactionId",
        "clientTransactionId",
        "email",
        "type",
        "isActive",
      ])
        if (Model.schema.path(key) && req.query[key] !== undefined)
          filter[key] = String(req.query[key]);
      if (req.query.from || req.query.to)
        filter.createdAt = {
          ...(req.query.from ? { $gte: new Date(req.query.from) } : {}),
          ...(req.query.to ? { $lte: new Date(req.query.to) } : {}),
        };
      return list(Model, filter, req);
    }),
  );
  admin.get(
    "/" + resource + "/:id",
    run(
      async (req) =>
        (await Model.findOne(
          resource === "transactions"
            ? { transactionId: req.params.id }
            : { _id: req.params.id },
        ).lean()) || fail(404, "Record unavailable."),
    ),
  );
}
admin.get(
  "/dashboard",
  run(async () => {
    const counts = {
      users: [User, {}],
      activeUsers: [User, { isActive: true }],
      wallets: [Wallet, {}],
      transactions: [Transaction, {}],
      settled: [Transaction, { status: "SETTLED" }],
      failed: [Transaction, { status: { $in: ["FAILED", "REJECTED"] } }],
      nodes: [MeshNode, {}],
      activeRelays: [MeshNode, { active: true, type: "RELAY" }],
      activeBridges: [MeshNode, { active: true, type: "BRIDGE" }],
      pendingAuthorization: [
        MeshPacket,
        { status: "PENDING_AUTHORIZATION", expiresAt: { $gt: new Date() } },
      ],
      expired: [
        MeshPacket,
        { status: { $ne: "SETTLED" }, expiresAt: { $lte: new Date() } },
      ],
    };
    const metrics = Object.fromEntries(
      await Promise.all(
        Object.entries(counts).map(async ([k, [m, f]]) => [
          k,
          await m.countDocuments(f),
        ]),
      ),
    );
    const channels = await Transaction.aggregate([
      {
        $group: {
          _id: "$channel",
          count: { $sum: 1 },
          volume: {
            $sum: { $cond: [{ $eq: ["$status", "SETTLED"] }, "$amount", 0] },
          },
        },
      },
    ]);
    metrics.settledVolume = channels.reduce((sum, c) => sum + c.volume, 0);
    for (const channel of ["ONLINE", "OFFLINE", "OFFLINE_MESH"])
      metrics[channel] = channels.find((c) => c._id === channel)?.count || 0;
    metrics.pendingPackets = await MeshPacket.countDocuments({
      status: { $in: ["RECEIVED", "FORWARDED", "PENDING_AUTHORIZATION"] },
      expiresAt: { $gt: new Date() },
    });
    return metrics;
  }),
);
for (const [key, Model] of [
  ["transactions", Transaction],
  ["users", User],
  ["mesh", MeshPacket],
])
  admin.get(
    "/analytics/" + key,
    run((req) =>
      Model.aggregate([
        {
          $match: {
            createdAt: {
              $gte: new Date(req.query.from || Date.now() - 30 * 86400000),
              $lte: new Date(req.query.to || Date.now()),
            },
          },
        },
        {
          $group: {
            _id: {
              day: {
                $dateToString: { format: "%Y-%m-%d", date: "$createdAt" },
              },
              status: "$status",
              channel: "$channel",
            },
            count: { $sum: 1 },
            volume: {
              $sum: { $cond: [{ $eq: ["$status", "SETTLED"] }, "$amount", 0] },
            },
          },
        },
        { $sort: { "_id.day": -1 } },
      ]),
    ),
  );
for (const [resource, Model, field] of [
  ["users", User, "isActive"],
  ["wallets", Wallet, "status"],
])
  admin.patch(
    "/" + resource + "/:id/status",
    transactionRateLimit,
    run(async (req) => {
      const value = req.body[field],
        reason = String(req.body.reason || "")
          .trim()
          .slice(0, 300);
      if (
        !reason ||
        (resource === "users"
          ? typeof value !== "boolean"
          : !["BLOCKED", "ACTIVE"].includes(value))
      )
        fail(400, "Valid status and reason required.");
      let owner;
      await mongoose.connection.transaction(async (session) => {
        const row = await Model.findById(req.params.id).session(session);
        if (!row) fail(404, "Record unavailable.");
        owner = row.userId || row._id;
        if (String(owner) === req.user.id)
          fail(409, "Choose a different account.");
        await AuditLog.create(
          [
            {
              admin: req.user.id,
              target: row.id,
              resource,
              previous: String(row[field]),
              next: String(value),
              reason,
            },
          ],
          { session },
        );
        await Notification.create(
          [
            {
              userId: owner,
              eventId: new mongoose.Types.ObjectId().toString(),
              type: "ACCOUNT_STATUS_CHANGED",
              message:
                "Your demo " + resource.slice(0, -1) + " status was updated.",
            },
          ],
          { session },
        );
        row[field] = value;
        await row.save({ session });
        await RefreshToken.updateMany(
          { userId: owner, revokedAt: null },
          { revokedAt: new Date() },
          { session },
        );
      });
      disconnectUser(owner);
      monitor();
      return { ok: true };
    }),
  );
