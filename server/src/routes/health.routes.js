import { Router } from "express";
import { serverKey } from "../controllers/health.controller.js";

export const healthRouter = Router();
healthRouter.get("/server-key", serverKey);
