const splitOrigins = (value) =>
  value
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
if (
  process.env.NODE_ENV === "production" &&
  ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET"].some(
    (k) =>
      !process.env[k] ||
      process.env[k].length < 32 ||
      process.env[k].startsWith("development-only"),
  )
)
  throw Error("Configure strong JWT secrets for production.");

export const env = {
  port: Number(process.env.PORT || 8080),
  mongodbUri:
    process.env.MONGODB_URI ||
    "mongodb://localhost:27017/upi_mesh?replicaSet=rs0",
  packetMaxAgeSeconds: Number(process.env.PACKET_MAX_AGE_SECONDS || 86400),
  idempotencyTtlSeconds: Number(process.env.IDEMPOTENCY_TTL_SECONDS || 86400),
  allowedOrigins: splitOrigins(
    process.env.CORS_ORIGIN || "http://127.0.0.1:5173,http://localhost:5173",
  ),
  jwtAccessSecret:
    process.env.JWT_ACCESS_SECRET ||
    "development-only-change-this-access-secret",
  jwtRefreshSecret:
    process.env.JWT_REFRESH_SECRET ||
    "development-only-change-this-refresh-secret",
  accessTokenMinutes: Number(process.env.ACCESS_TOKEN_MINUTES || 15),
  refreshTokenDays: Number(process.env.REFRESH_TOKEN_DAYS || 14),
  offlinePaymentTtlSeconds: Number(
    process.env.OFFLINE_PAYMENT_TTL_SECONDS || 86400,
  ),
  offlineSyncBatchLimit: Number(process.env.OFFLINE_SYNC_BATCH_LIMIT || 25),
  cookieSecure: process.env.NODE_ENV === "production",
};

export const corsOptions = {
  origin(origin, callback) {
    if (!origin || env.allowedOrigins.includes(origin))
      return callback(null, true);
    return callback(new Error("Origin not allowed by CORS"));
  },
  methods: ["GET", "POST", "PATCH", "DELETE"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Bridge-Node-Id",
    "X-Hop-Count",
  ],
  credentials: true,
};
