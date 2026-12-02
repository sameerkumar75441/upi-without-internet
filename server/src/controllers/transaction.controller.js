import { Transaction } from "../models/index.js";
import { publicTransaction, settleOnlineTransfer } from "../services/transaction.service.js";

const ownFilter = wallet => ({ $or: [{ senderWalletId: wallet._id }, { receiverWalletId: wallet._id }] });

export async function onlineTransfer(req, res) {
  const result = await settleOnlineTransfer({ senderWallet: req.wallet, receiverVpa: req.body.receiverVpa, amount: req.body.amount, pin: req.body.pin, clientTransactionId: req.body.clientTransactionId });
  if (result.error) return res.status(result.status).json({ error: result.error, code: result.code });
  return res.status(result.duplicate ? 200 : 201).json({ transaction: publicTransaction(result.transaction), duplicate: Boolean(result.duplicate) });
}

export async function listTransactions(req, res) {
  const page = Math.max(1, Number(req.query.page) || 1), limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const filter = ownFilter(req.wallet);
  if (req.query.status) filter.status = req.query.status;
  const [items, total] = await Promise.all([Transaction.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit), Transaction.countDocuments(filter)]);
  res.json({ items: items.map(publicTransaction), pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
}

export async function transactionDetail(req, res) {
  const transaction = await Transaction.findOne({ _id: req.params.id, ...ownFilter(req.wallet) });
  if (!transaction) return res.status(404).json({ error: "Transaction not found." });
  res.json({ transaction: publicTransaction(transaction) });
}

export async function summary(req, res) {
  const filter = ownFilter(req.wallet);
  const [sent, received, settled, rejected] = await Promise.all([
    Transaction.aggregate([{ $match: { senderWalletId: req.wallet._id, status: "SETTLED", channel: "ONLINE" } }, { $group: { _id: null, total: { $sum: "$amount" } } }]),
    Transaction.aggregate([{ $match: { receiverWalletId: req.wallet._id, status: "SETTLED", channel: "ONLINE" } }, { $group: { _id: null, total: { $sum: "$amount" } } }]),
    Transaction.countDocuments({ ...filter, status: "SETTLED" }),
    Transaction.countDocuments({ ...filter, status: { $in: ["FAILED", "REJECTED"] } }),
  ]);
  res.json({ currentBalance: req.wallet.balance, totalSent: sent[0]?.total || 0, totalReceived: received[0]?.total || 0, successfulTransactionCount: settled, failedRejectedTransactionCount: rejected });
}

export async function retryTransaction(req, res) {
  const transaction = await Transaction.findOne({ _id: req.params.id, ...ownFilter(req.wallet) });
  if (!transaction) return res.status(404).json({ error: "Transaction not found." });
  res.status(409).json({ error: "This transaction cannot be retried. Create a new simulated payment." });
}
