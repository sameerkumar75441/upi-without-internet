import { io } from "socket.io-client";
import { API_URL } from "./apiClient.js";

export function createSocketClient() {
  return io(API_URL.replace(/\/api\/?$/, ""));
}
