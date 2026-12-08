import mongoose from "mongoose";
const { Schema } = mongoose;
const schema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true },
  eventId: { type: String, required: true },
  type: String,
  message: String,
  transactionId: String,
  readAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, expires: 7776000 },
});
schema.index({ userId: 1, eventId: 1 }, { unique: true });
schema.index({ userId: 1, readAt: 1, createdAt: -1 });
export const Notification = mongoose.model("Notification", schema);
export const AuditLog = mongoose.model(
  "AuditLog",
  new Schema(
    {
      admin: Schema.Types.ObjectId,
      target: Schema.Types.ObjectId,
      resource: String,
      previous: String,
      next: String,
      reason: String,
    },
    { timestamps: true },
  ),
);
