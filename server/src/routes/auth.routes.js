import { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import * as auth from "../controllers/auth.controller.js";
export const authRouter = Router();
authRouter.post("/register", auth.register); authRouter.post("/login", auth.login); authRouter.post("/refresh", auth.refresh); authRouter.post("/logout", auth.logout);
authRouter.get("/me", authenticate, auth.me); authRouter.patch("/profile", authenticate, auth.updateProfile); authRouter.patch("/change-password", authenticate, auth.changePassword); authRouter.patch("/change-pin", authenticate, auth.changePin);
