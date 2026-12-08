import { Notification } from "../models/activity.js";
import { invalidate } from "./realtime.js";
export async function notify(userId, eventId, type, message) {
  const result = await Notification.updateOne(
    { userId, eventId },
    { $setOnInsert: { type, message } },
    { upsert: true },
  );
  if (result.upsertedCount) invalidate(userId, "notification:new");
}
