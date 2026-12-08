import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import { User, Wallet, RefreshToken } from "../models/index.js";
import { attach, monitor } from "../services/realtime.js";
import { corsOptions, env } from "./env.js";

export function createSocketServer(httpServer) {
  const io = new Server(httpServer, {
    cors: corsOptions,
    maxHttpBufferSize: 8192,
  });
  attach(io);
  const attempts = new Map();
  const sweep = setInterval(() => {
    for (const [ip, entry] of attempts)
      if (entry.until <= Date.now()) attempts.delete(ip);
  }, 60000);
  sweep.unref();
  httpServer.once("close", () => clearInterval(sweep));
  io.use(async (socket, next) => {
    const ip = socket.handshake.address;
    let entry = attempts.get(ip);
    if (!entry || entry.until <= Date.now()) {
      entry = { until: Date.now() + 60000, count: 0 };
      attempts.set(ip, entry);
    }
    if (++entry.count > 90) return next(Error("Connection limit reached"));
    try {
      const claims = jwt.verify(
        socket.handshake.auth.token,
        env.jwtAccessSecret,
        { algorithms: ["HS256"] },
      );
      const [user, wallet] = await Promise.all([
        User.findOne({ _id: claims.sub, isActive: true }),
        Wallet.findOne({ userId: claims.sub, status: "ACTIVE" }),
      ]);
      if (
        !user ||
        !wallet ||
        !claims.sid ||
        !(await RefreshToken.exists({
          _id: claims.sid,
          userId: user.id,
          revokedAt: null,
          expiresAt: { $gt: new Date() },
        }))
      )
        throw Error();
      socket.join("session:" + claims.sid);
      socket.data = {
        user: user.id,
        wallet: wallet.id,
        session: claims.sid,
        admin: user.role === "admin",
        expires: claims.exp * 1000,
      };
      next();
    } catch {
      next(Error("Authentication required"));
    }
  });
  io.on("connection", (socket) => {
    socket.join("user:" + socket.data.user);
    socket.join("wallet:" + socket.data.wallet);
    if (socket.data.admin) socket.join("admin:monitoring");
    socket.on("subscribe", (_room, ack) => {
      if (typeof ack === "function")
        ack({ ok: false, code: "SERVER_MANAGED_ROOMS" });
    });
    const timer = setTimeout(
      () => socket.disconnect(true),
      Math.max(0, socket.data.expires - Date.now()),
    );
    socket.on("disconnect", () => clearTimeout(timer));
  });
  return io;
}

export function createPublisher(io) {
  return monitor;
}
