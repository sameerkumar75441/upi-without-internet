import { io } from "socket.io-client";
import { getAccessToken } from "./authSession.js";
import { API_URL } from "./apiClient.js";

export function createSocketClient() {
  return io(API_URL.replace(/\/api\/?$/, ""), {
    auth: (cb) => cb({ token: getAccessToken() }),
  });
}
