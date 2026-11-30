import { Server } from "socket.io";
import { corsOptions } from "./env.js";

export function createSocketServer(httpServer) {
  return new Server(httpServer, { cors: corsOptions });
}

export function createPublisher(io) {
  return (type, payload = {}) => io.emit("mesh:update", { type, occurredAt: Date.now(), ...payload });
}
