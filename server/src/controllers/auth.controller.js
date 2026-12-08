import bcrypt from "bcryptjs";
import { disconnectSession } from "../services/realtime.js";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { RefreshToken, User, Wallet } from "../models/index.js";

const refreshCookie = "meshpay_refresh";
const safe = (user, wallet) => ({
  user: {
    id: user._id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
  },
  wallet: {
    id: wallet._id,
    vpa: wallet.vpa,
    balance: wallet.balance,
    currency: wallet.currency,
    status: wallet.status,
  },
});
const tokenHash = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");
const accessToken = (user, sid) =>
  jwt.sign(
    { sid, sub: user._id.toString(), role: user.role },
    env.jwtAccessSecret,
    { expiresIn: `${env.accessTokenMinutes}m` },
  );
const cookieOptions = {
  httpOnly: true,
  secure: env.cookieSecure,
  sameSite: "lax",
  path: "/api/auth",
  maxAge: env.refreshTokenDays * 86400000,
};
async function uniqueVpa(email) {
  const base =
    email
      .split("@")[0]
      .replace(/[^a-z0-9]/gi, "")
      .toLowerCase()
      .slice(0, 20) || "user";
  let candidate = `${base}@meshpay`;
  let suffix = 1;
  while (await Wallet.exists({ vpa: candidate }))
    candidate = `${base}${suffix++}@meshpay`;
  return candidate;
}
async function issue(res, user, wallet, deviceLabel = "Browser") {
  const refresh = jwt.sign(
    { sub: user._id.toString(), nonce: crypto.randomUUID() },
    env.jwtRefreshSecret,
    { expiresIn: `${env.refreshTokenDays}d` },
  );
  const session = await RefreshToken.create({
    userId: user._id,
    tokenHash: tokenHash(refresh),
    deviceLabel,
    expiresAt: new Date(Date.now() + env.refreshTokenDays * 86400000),
  });
  res.cookie(refreshCookie, refresh, cookieOptions);
  return { accessToken: accessToken(user, session.id), ...safe(user, wallet) };
}
function validate({ fullName, email, password, pin }, registration = false) {
  if (registration && (!fullName?.trim() || fullName.trim().length < 2))
    return "Enter a valid name.";
  if ((registration || email) && !/^\S+@\S+\.\S+$/.test(email || ""))
    return "Enter a valid email address.";
  if ((registration || password) && String(password || "").length < 8)
    return "Password must contain at least 8 characters.";
  if ((registration || pin) && !/^\d{4,8}$/.test(String(pin || "")))
    return "PIN must contain 4 to 8 digits.";
}

export async function register(req, res) {
  try {
    const error = validate(req.body, true);
    if (error) return res.status(400).json({ error });
    const email = req.body.email.toLowerCase().trim();
    if (await User.exists({ email }))
      return res
        .status(409)
        .json({ error: "An account with this email already exists." });
    const user = await User.create({
      fullName: req.body.fullName.trim(),
      email,
      passwordHash: await bcrypt.hash(req.body.password, 12),
    });
    const wallet = await Wallet.create({
      userId: user._id,
      vpa: await uniqueVpa(email),
      pinHash: await bcrypt.hash(String(req.body.pin), 12),
      balance: 0,
    });
    res
      .status(201)
      .json(await issue(res, user, wallet, req.get("User-Agent") || "Browser"));
  } catch (error) {
    res.status(error?.code === 11000 ? 409 : 400).json({
      error:
        error?.code === 11000
          ? "An account with this email already exists."
          : "Unable to create account.",
    });
  }
}
export async function login(req, res) {
  const user = await User.findOne({
    email: String(req.body.email || "").toLowerCase(),
  }).select("+passwordHash");
  if (
    !user ||
    !(await bcrypt.compare(String(req.body.password || ""), user.passwordHash))
  )
    return res.status(401).json({ error: "Invalid email or password." });
  const wallet = await Wallet.findOne({ userId: user._id });
  if (!user.isActive || !wallet || wallet.status !== "ACTIVE")
    return res.status(403).json({ error: "Account is inactive or blocked." });
  res.json(await issue(res, user, wallet, req.get("User-Agent") || "Browser"));
}
export async function refresh(req, res) {
  try {
    const token = req.cookies?.[refreshCookie];
    const payload = jwt.verify(token, env.jwtRefreshSecret);
    const stored = await RefreshToken.findOne({
      tokenHash: tokenHash(token),
      revokedAt: null,
    });
    if (!stored || stored.userId.toString() !== payload.sub) throw new Error();
    stored.revokedAt = new Date();
    await stored.save();
    const user = await User.findById(payload.sub);
    const wallet = await Wallet.findOne({ userId: payload.sub });
    if (!user || !wallet || !user.isActive || wallet.status !== "ACTIVE")
      throw new Error();
    res.json(
      await issue(res, user, wallet, req.get("User-Agent") || "Browser"),
    );
  } catch {
    res.status(401).json({ error: "Session expired. Please sign in again." });
  }
}
export async function logout(req, res) {
  const token = req.cookies?.[refreshCookie];
  if (token) {
    const session = await RefreshToken.findOneAndUpdate(
      { tokenHash: tokenHash(token) },
      { $set: { revokedAt: new Date() } },
    );
    if (session) disconnectSession(session.id);
  }
  res.clearCookie(refreshCookie, cookieOptions).json({ status: "signed out" });
}
export function me(req, res) {
  res.json(safe(req.user, req.wallet));
}
export async function updateProfile(req, res) {
  const fullName = req.body.fullName?.trim();
  if (!fullName || fullName.length < 2 || fullName.length > 80)
    return res.status(400).json({ error: "Enter a valid name." });
  req.user.fullName = fullName;
  await req.user.save();
  res.json(safe(req.user, req.wallet));
}
export async function changePassword(req, res) {
  const { currentPassword, newPassword } = req.body;
  const user = await User.findById(req.user._id).select("+passwordHash");
  if (!(await bcrypt.compare(String(currentPassword || ""), user.passwordHash)))
    return res.status(401).json({ error: "Current password is incorrect." });
  if (String(newPassword || "").length < 8)
    return res
      .status(400)
      .json({ error: "Password must contain at least 8 characters." });
  user.passwordHash = await bcrypt.hash(newPassword, 12);
  await user.save();
  res.json({ status: "password updated" });
}
export async function changePin(req, res) {
  const { currentPin, newPin } = req.body;
  const wallet = await Wallet.findById(req.wallet._id).select("+pinHash");
  if (!(await bcrypt.compare(String(currentPin || ""), wallet.pinHash)))
    return res.status(401).json({ error: "Current PIN is incorrect." });
  if (!/^\d{4,8}$/.test(String(newPin || "")))
    return res.status(400).json({ error: "PIN must contain 4 to 8 digits." });
  wallet.pinHash = await bcrypt.hash(String(newPin), 12);
  await wallet.save();
  res.json({ status: "PIN updated" });
}
