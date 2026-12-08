const records = new Map();
export function transactionRateLimit(req, res, next) {
  const key = `${req.ip}:${req.user?._id || "unknown"}`;
  const now = Date.now();
  const recent = (records.get(key) || []).filter((time) => now - time < 60000);
  recent.push(now);
  records.set(key, recent);
  if (recent.length > 8)
    return res
      .status(429)
      .json({ error: "Too many payment attempts. Please wait a minute." });
  next();
}
