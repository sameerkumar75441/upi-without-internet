import { Transaction } from "../models/index.js";
import { notify } from "../services/notify.js";
import {
  publicTransaction,
  settleOnlineTransfer,
} from "../services/transaction.service.js";

const ownFilter = (wallet) => ({
  $or: [{ senderWalletId: wallet._id }, { receiverWalletId: wallet._id }],
});

export async function onlineTransfer(req, res) {
  const result = await settleOnlineTransfer({
    senderWallet: req.wallet,
    receiverVpa: req.body.receiverVpa,
    amount: req.body.amount,
    pin: req.body.pin,
    clientTransactionId: req.body.clientTransactionId,
  });
  if (result.error) {
    if (result.code === "INSUFFICIENT_BALANCE")
      await notify(
        req.user.id,
        "failed:" + req.body.clientTransactionId,
        "PAYMENT_FAILED",
        "Insufficient demo balance.",
      );
    return res
      .status(result.status)
      .json({ error: result.error, code: result.code });
  }
  return res.status(result.duplicate ? 200 : 201).json({
    transaction: publicTransaction(result.transaction),
    duplicate: Boolean(result.duplicate),
  });
}

export async function listTransactions(req, res) {
  const {
    q = "",
    direction = "",
    channel = "",
    status = "",
    from = "",
    until = "",
  } = req.query;
  const page = Number(req.query.page ?? 1),
    limit = Number(req.query.limit ?? 20);
  const validDate = (value) =>
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value + "T");
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    !Number.isSafeInteger((page - 1) * limit) ||
    typeof q !== "string" ||
    q.length > 128 ||
    !["", "Sent", "Received"].includes(direction) ||
    (channel &&
      !Transaction.schema.path("channel").enumValues.includes(channel)) ||
    (status &&
      !Transaction.schema.path("status").enumValues.includes(status)) ||
    (from && !validDate(from)) ||
    (until && !validDate(until)) ||
    (from && until && from > until)
  )
    return res
      .status(400)
      .json({ error: "Check the transaction filters and date range." });
  const filter = ownFilter(req.wallet);
  if (direction === "Sent") {
    filter.senderWalletId = req.wallet._id;
    filter.channel = { $ne: "TOPUP" };
  }
  if (direction === "Received") filter.receiverWalletId = req.wallet._id;
  if (channel) filter.channel = channel;
  if (direction === "Sent" && channel === "TOPUP") filter.channel = { $in: [] };
  if (status) filter.status = status;
  if (from || until)
    filter.createdAt = {
      ...(from && { $gte: new Date(from) }),
      ...(until && { $lt: new Date(Date.parse(until) + 86400000) }),
    };
  if (q.trim()) {
    const literal = Array.from(q.trim(), (c) =>
      "\\^$.*+?()[]{}|".includes(c) ? "\\" + c : c,
    ).join("");
    const match = new RegExp(literal, "i");
    filter.$and = [
      {
        $or: [
          "transactionId",
          "clientTransactionId",
          "senderVpa",
          "receiverVpa",
          "channel",
        ].map((key) => ({ [key]: match })),
      },
    ];
  }
  const [items, total] = await Promise.all([
    Transaction.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Transaction.countDocuments(filter),
  ]);
  res.json({
    items: items.map(publicTransaction),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
}

export async function transactionDetail(req, res) {
  const transaction = await Transaction.findOne({
    _id: req.params.id,
    ...ownFilter(req.wallet),
  });
  if (!transaction)
    return res.status(404).json({ error: "Transaction not found." });
  res.json({ transaction: publicTransaction(transaction) });
}

export async function summary(req, res) {
  const filter = ownFilter(req.wallet);
  const [sent, received, settled, rejected] = await Promise.all([
    Transaction.aggregate([
      {
        $match: {
          senderWalletId: req.wallet._id,
          status: "SETTLED",
          channel: "ONLINE",
        },
      },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]),
    Transaction.aggregate([
      {
        $match: {
          receiverWalletId: req.wallet._id,
          status: "SETTLED",
          channel: "ONLINE",
        },
      },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]),
    Transaction.countDocuments({ ...filter, status: "SETTLED" }),
    Transaction.countDocuments({
      ...filter,
      status: { $in: ["FAILED", "REJECTED"] },
    }),
  ]);
  res.json({
    currentBalance: req.wallet.balance,
    totalSent: sent[0]?.total || 0,
    totalReceived: received[0]?.total || 0,
    successfulTransactionCount: settled,
    failedRejectedTransactionCount: rejected,
  });
}

export async function retryTransaction(req, res) {
  const transaction = await Transaction.findOne({
    _id: req.params.id,
    ...ownFilter(req.wallet),
  });
  if (!transaction)
    return res.status(404).json({ error: "Transaction not found." });
  res.status(409).json({
    error:
      "This transaction cannot be retried. Create a new simulated payment.",
  });
}
