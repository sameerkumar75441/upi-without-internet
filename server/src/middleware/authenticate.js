import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { User, Wallet } from "../models/index.js";

export async function authenticate(req, res, next) {
  try {
    const token = (req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token)
      return res.status(401).json({ error: "Authentication required." });
    const payload = jwt.verify(token, env.jwtAccessSecret);
    const [user, wallet] = await Promise.all([
      User.findById(payload.sub),
      Wallet.findOne({ userId: payload.sub }),
    ]);
    if (!user || !wallet || !user.isActive || wallet.status !== "ACTIVE")
      return res.status(401).json({ error: "Account is unavailable." });
    req.user = user;
    req.wallet = wallet;
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired access token." });
  }
}
