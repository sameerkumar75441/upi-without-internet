import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { once } from "node:events";
import jwt from "jsonwebtoken";
import { env } from "./src/config/env.js";
const { io } = createRequire(
  new URL("../client/package.json", import.meta.url),
)("socket.io-client");
import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";
export async function verifyRealtime({
  origin,
  base,
  page,
  a,
  b,
  db,
  request,
}) {
  const issuer = base.replace(/\/api$/, "");
  const guest = await request("/auth/login", {
    email: "carol.demo@meshpay.local",
    password: "DemoPassword123",
  });
  const probe = io(issuer, {
    auth: { token: guest.accessToken },
    reconnection: false,
  });
  try {
    await once(probe, "connect");
    for (const room of ["admin:monitoring", "user:another-user"]) {
      const response = await probe.timeout(5000).emitWithAck("subscribe", room);
      assert.equal(response.code, "SERVER_MANAGED_ROOMS");
    }
    const ended = once(probe, "disconnect");
    await request("/auth/logout", {}, null, 200, { Cookie: guest.cookie });
    await ended;
  } finally {
    probe.close();
  }
  console.log("PASS server-managed rooms and server-side logout disconnect");
  for (const token of [
    undefined,
    "invalid",
    jwt.sign({ sub: "expired" }, env.jwtAccessSecret, { expiresIn: -1 }),
  ]) {
    const socket = io(issuer, {
      auth: { token },
      forceNew: true,
      reconnection: false,
    });
    try {
      assert.equal(
        (await once(socket, "connect_error"))[0].message,
        "Authentication required",
      );
    } finally {
      socket.close();
    }
  }
  const second = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const receiver = await second.newPage();
    await receiver.goto(origin);
    await receiver
      .getByPlaceholder("you@example.com")
      .fill("bob.demo@meshpay.local");
    await receiver
      .getByPlaceholder("At least 8 characters")
      .fill("DemoPassword123");
    await receiver.getByRole("button", { name: /^Sign in/ }).click();
    await receiver.getByText("Live", { exact: true }).waitFor();
    const before = (await request("/notifications/unread-count", null, b))
      .count;
    const intent = {
      clientTransactionId: randomUUID(),
      amount: 13,
      receiverVpa: "bob@demo",
      pin: "1234",
    };
    await request("/transactions/online", intent, a, 201);
    await receiver
      .getByText("Demo payment received.", { exact: false })
      .first()
      .waitFor();
    await receiver.locator('[aria-label="Notifications"]').click();
    await receiver.getByText("Received ₹13", { exact: true }).waitFor();
    await request("/transactions/online", intent, a, 200);
    assert.equal(
      (await request("/notifications/unread-count", null, b)).count,
      before + 1,
    );
    const note = (await request("/notifications", null, b)).items.find(
      (n) => n.message === "Received ₹13",
    );
    const patch = (path, token, body) =>
      fetch(base + path, {
        method: "PATCH",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    assert.equal(
      (await patch("/notifications/" + note._id + "/read", a, {})).status,
      404,
    );
    assert.equal(
      (await patch("/notifications/" + note._id + "/read", b, {})).status,
      200,
    );
    await request("/admin/dashboard", null, b, 403);
    const cred = {
      email: "monitor@example.test",
      password: randomUUID(),
      fullName: "Test Monitor",
      pin: "1246",
    };
    const registered = await request("/auth/register", cred, null, 201);
    await db
      .collection("users")
      .updateOne({ email: cred.email }, { $set: { role: "admin" } });
    const token = (await request("/auth/login", cred)).accessToken;
    assert.ok((await request("/admin/dashboard", null, token)).users >= 5);
    assert.ok(await request("/admin/analytics/transactions", null, token));
    const filtered = await request(
      "/admin/transactions?clientTransactionId=" + intent.clientTransactionId,
      null,
      token,
    );
    assert.equal(filtered.total, 1);
    assert.equal(filtered.items[0].amount, 13);
    const detail = await request(
      "/admin/transactions/" + filtered.items[0].transactionId,
      null,
      token,
    );
    assert.equal(detail.clientTransactionId, intent.clientTransactionId);
    const carol = await request("/auth/login", {
      email: "carol.demo@meshpay.local",
      password: "DemoPassword123",
    });
    const statusPath = "/admin/users/" + carol.user.id + "/status";
    assert.equal(
      (
        await patch(statusPath, token, {
          isActive: false,
          reason: "Account access test",
        })
      ).status,
      200,
    );
    await request("/auth/me", null, carol.accessToken, 401);
    assert.equal(
      (
        await patch(statusPath, token, {
          isActive: true,
          reason: "Restore test account",
        })
      ).status,
      200,
    );
    const restored = await request("/auth/login", {
      email: "carol.demo@meshpay.local",
      password: "DemoPassword123",
    });
    const failed = {
      clientTransactionId: randomUUID(),
      receiverVpa: "bob@demo",
      amount: 990000,
      pin: "1234",
    };
    await request("/transactions/online", failed, restored.accessToken, 400);
    assert.equal(
      (
        await request(
          "/notifications?type=PAYMENT_SENT",
          null,
          restored.accessToken,
        )
      ).total,
      0,
    );
    assert.equal(
      (
        await request(
          "/notifications?type=PAYMENT_FAILED",
          null,
          restored.accessToken,
        )
      ).total,
      1,
    );
    console.log(
      "PASS transaction monitoring filters, detail, block/reactivate and rollback notification checks",
    );
    const bob = await request("/auth/me", null, b);
    const walletBefore = (await request("/wallets/me", null, b)).wallet.balance;
    // Physically disconnect this browser session while the REST client settles a payment.
    await receiver.context().setOffline(true);
    const missed = { ...intent, amount: 17, clientTransactionId: randomUUID() };
    const settled = await request("/transactions/online", missed, a, 201);
    await receiver.context().setOffline(false);
    await receiver.getByText("Received ₹17", { exact: true }).waitFor();
    const formatted =
      "₹" +
      (walletBefore + 17).toLocaleString("en-IN", { minimumFractionDigits: 2 });
    await receiver
      .getByRole("navigation", { name: "Workspace", exact: true })
      .getByRole("button", { name: "Overview", exact: true })
      .click();
    await receiver
      .locator(".balance-card strong")
      .filter({ hasText: formatted })
      .waitFor();
    await receiver.reload();
    await receiver.locator('[aria-label="Notifications"]').click();
    await receiver.getByText("Received ₹17", { exact: true }).waitFor();
    assert.equal(
      (await request("/transactions", null, b)).items.filter(
        (t) => t.transactionId === settled.transaction.transactionId,
      ).length,
      1,
    );
    // Seed only nonfinancial fixtures in this run's isolated database to cross the page boundary.
    const { ObjectId } = (await import("mongoose")).default.Types;
    await db
      .collection("notifications")
      .insertMany(
        Array.from({ length: 26 }, () => ({
          userId: new ObjectId(bob.user.id),
          eventId: randomUUID(),
          type: "SYSTEM_NOTIFICATION",
          message: "Pagination fixture",
          readAt: null,
          createdAt: new Date(),
        })),
      );
    const first = await request(
      "/notifications?type=SYSTEM_NOTIFICATION&page=1",
      null,
      b,
    );
    const next = await request(
      "/notifications?type=SYSTEM_NOTIFICATION&page=2",
      null,
      b,
    );
    assert.equal(first.items.length, 25);
    assert.equal(next.items.length, 1);
    assert.ok(first.items.every((item) => item._id !== next.items[0]._id));
    assert.equal((await patch("/notifications/read-all", b, {})).status, 200);
    assert.equal(
      (await request("/notifications/unread-count", null, b)).count,
      0,
    );
    console.log(
      "PASS missed payment recovery, receiver balance, refresh persistence, pagination, mark all read",
    );
    const blockedSocket = io(issuer, {
      auth: { token: b },
      forceNew: true,
      reconnection: false,
    });
    await once(blockedSocket, "connect");
    const disconnected = once(blockedSocket, "disconnect");
    assert.equal(
      (
        await patch("/admin/wallets/" + bob.wallet.id + "/status", token, {
          status: "BLOCKED",
          reason: "integration check",
        })
      ).status,
      200,
    );
    await disconnected;
    blockedSocket.close();
    await request("/wallets/me", null, b, 401);
    assert.equal(
      (await request("/admin/audit-logs", null, token)).items[0].next,
      "BLOCKED",
    );
    console.log(
      "PASS realtime receiver notification, deduplication, private read isolation, admin metrics, freeze and audit",
    );
  } finally {
    await second.close();
  }
}
