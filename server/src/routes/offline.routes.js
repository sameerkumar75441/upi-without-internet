import { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import { transactionRateLimit } from "../middleware/rateLimit.js";
import { syncOfflinePayments } from "../controllers/offline.controller.js";

export const offlineRouter = Router();
offlineRouter.use(authenticate);
offlineRouter.post("/sync", transactionRateLimit, syncOfflinePayments);
