import { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import { transactionRateLimit } from "../middleware/rateLimit.js";
import * as transactions from "../controllers/transaction.controller.js";
export const transactionRouter = Router();
transactionRouter.use(authenticate);
transactionRouter.post(
  "/online",
  transactionRateLimit,
  transactions.onlineTransfer,
);
transactionRouter.get("/summary", transactions.summary);
transactionRouter.get("/:id", transactions.transactionDetail);
transactionRouter.post("/:id/retry", transactions.retryTransaction);
transactionRouter.get("/", transactions.listTransactions);
