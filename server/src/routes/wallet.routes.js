import { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import * as wallet from "../controllers/wallet.controller.js";
export const walletRouter = Router();
walletRouter.use(authenticate);
walletRouter.get("/me", wallet.myWallet);
walletRouter.get("/balance-history", wallet.balanceHistory);
walletRouter.post("/demo-topup", wallet.demoTopup);
walletRouter.get("/:vpa", wallet.validateVpa);
