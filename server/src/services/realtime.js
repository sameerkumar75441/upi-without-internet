import { randomUUID } from "node:crypto";
let io;
export function disconnectSession(id) {
  io?.in("session:" + id).disconnectSockets(true);
}
export function attach(server) {
  io = server;
}
export function invalidate(
  user,
  event = "activity:updated",
  eventId = randomUUID(),
) {
  io?.to("user:" + user).emit(event, { eventId, at: Date.now() });
}
export function monitor() {
  io?.to("admin:monitoring").emit("admin:updated", { at: Date.now() });
}
export function disconnectUser(user) {
  io?.in("user:" + user).disconnectSockets(true);
}
