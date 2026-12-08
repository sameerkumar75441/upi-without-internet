import "dotenv/config";
import { verifyRealtime } from "./verify-phase6.mjs";
import { verifyVisual } from "./verify-phase7.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { chromium } from "playwright-core";
const db = "p5_" + randomUUID().replaceAll("-", "");
const uri = new URL(process.env.MONGODB_URI);
uri.pathname = "/" + db;
const visual = process.argv.includes("--visual");
const realtimeOnly = process.argv.includes("--realtime-only") || visual;
const ports = process.argv.includes("--audit")
  ? [14277, 14278]
  : realtimeOnly
    ? [14275, 14276]
    : [14273, 14274];
const origin = "http://127.0.0.1:" + ports[0],
  base = "http://127.0.0.1:" + ports[1] + "/api";
const env = {
  ...process.env,
  PORT: String(ports[1]),
  MONGODB_URI: uri.href,
  CORS_ORIGIN: origin,
  VITE_API_URL: base,
  VITE_BRIDGE_MAX_ATTEMPTS: "6",
};
const profile = await mkdtemp(path.join(tmpdir(), "mesh-e2e-"));
let backend, web, ctx;
function child(args, cwd) {
  const p = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  p.stderr.on("data", (chunk) =>
    console.error(
      String(chunk)
        .split("\n")
        .filter((line) =>
          /^(TypeError|ReferenceError|Mongo\w*Error|Error:|    at )/.test(line),
        )
        .slice(0, 5)
        .join("\n")
        .replace(/mongodb\S+/gi, "[database]"),
    ),
  );
  return p;
}
async function ready(url) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await wait(300);
  }
  throw Error("Startup timeout " + url);
}
async function start() {
  backend = child(["src/index.js"], process.cwd());
  await ready(base.replace("/api", "/health"));
  assert.equal(backend.exitCode, null);
}
async function stop(p) {
  if (p && p.exitCode === null && p.signalCode === null) {
    const done = once(p, "exit");
    p.kill();
    await done;
  }
}
async function request(route, body, token, status = 200, headers = {}) {
  const r = await fetch(base + route, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json();
  assert.equal(r.status, status, route + " " + (data.error || ""));
  return { ...data, cookie: r.headers.get("set-cookie")?.split(";")[0] };
}
async function browser() {
  ctx = await chromium.launchPersistentContext(profile, {
    channel: "msedge",
    headless: true,
  });
  const page = ctx.pages()[0];
  page.on("dialog", (dialog) => dialog.accept());
  return page;
}
const login = (name) => ({
  email: name + ".demo@meshpay.local",
  password: "DemoPassword123",
});
try {
  await start();
  await mongoose.connect(uri.href, { autoIndex: false, autoCreate: false });
  await request("/auth/me", null, null, 401);
  const reg = await request(
    "/auth/register",
    {
      fullName: "Test User",
      email: "test@example.test",
      password: "DemoPassword123",
      pin: "1946",
    },
    null,
    201,
  );
  const refreshed = await request("/auth/refresh", {}, null, 200, {
    Cookie: reg.cookie,
  });
  await request("/auth/logout", {}, null, 200, { Cookie: refreshed.cookie });
  await request("/auth/refresh", {}, null, 401, { Cookie: refreshed.cookie });
  const a = (await request("/auth/login", login("alice"))).accessToken,
    b = (await request("/auth/login", login("bob"))).accessToken;
  if (process.argv.includes("--audit")) {
    const output = await mkdtemp(path.join(tmpdir(), "mesh-audit-build-"));
    const build = child(
      ["node_modules/vite/bin/vite.js", "build", "--outDir", output],
      path.resolve("../client"),
    );
    assert.equal((await once(build, "exit"))[0], 0);
    web = child(
      [
        "node_modules/vite/bin/vite.js",
        "preview",
        "--outDir",
        output,
        "--host",
        "127.0.0.1",
        "--port",
        String(ports[0]),
        "--strictPort",
      ],
      path.resolve("../client"),
    );
    await ready(origin);
    await (
      await import("./verify-polish.mjs")
    ).verifyPolish({ origin, request, db: mongoose.connection.db, token: a });
  } else if (realtimeOnly) {
    web = child(
      [
        "node_modules/vite/bin/vite.js",
        "--host",
        "127.0.0.1",
        "--port",
        String(ports[0]),
        "--strictPort",
      ],
      path.resolve("../client"),
    );
    await ready(origin);
    if (visual)
      await verifyVisual({
        origin,
        db: mongoose.connection.db,
        request,
        token: a,
      });
    else
      await verifyRealtime({
        origin,
        base,
        a,
        b,
        db: mongoose.connection.db,
        request,
      });
  } else {
    await request("/beneficiaries", { beneficiaryVpa: "bob@demo" }, a, 201);
    assert.equal((await request("/beneficiaries", null, a)).items.length, 1);
    await request(
      "/transactions/online",
      {
        receiverVpa: "bob@demo",
        amount: 1,
        pin: "1234",
        clientTransactionId: randomUUID(),
      },
      a,
      201,
    );
    console.log("PASS auth, beneficiaries, online transfer");
    const nodes = [];
    for (const type of ["SENDER", "RELAY", "BRIDGE"])
      nodes.push(
        (await request("/simulation/nodes", { name: type, type }, a)).nodeId,
      );
    for (let i = 0; i < 2; i++)
      await request(
        "/simulation/nodes/" + nodes[i] + "/connect",
        { target: nodes[i + 1] },
        a,
      );
    const packet = {
      origin: nodes[0],
      packetId: randomUUID(),
      clientTransactionId: randomUUID(),
      receiverVpa: "bob@demo",
      amount: 7,
      expiresAt: new Date(Date.now() + 300000).toISOString(),
    };
    const route = "/simulation/packets/" + packet.packetId;
    await request("/simulation/packets", packet, a);
    await request(route + "/forward", {}, a);
    const topology = () => request("/simulation/topology", null, a);
    const before = await topology();
    assert.equal(before.deliveries.length, 2);
    await stop(backend);
    await start();
    const after = await topology();
    for (const key of ["nodes", "packets", "deliveries"])
      assert.deepEqual(
        after[key].map((x) => x._id).sort(),
        before[key].map((x) => x._id).sort(),
      );
    await request(route + "/forward", {}, a);
    assert.equal((await topology()).deliveries.length, 3);
    await request("/simulation/packets", { ...packet, amount: 8 }, a, 409);
    await request(
      "/simulation/bridge/upload",
      { bridge: nodes[2], packetId: packet.packetId },
      a,
    );
    await request(route + "/confirm", { pin: "1234" }, b, 404);
    await mongoose.connection
      .collection("meshpackets")
      .updateOne(
        { packetId: packet.packetId },
        { $set: { expiresAt: new Date(0) } },
      );
    await request(route + "/confirm", { pin: "1234" }, a, 410);
    await mongoose.connection
      .collection("meshpackets")
      .updateOne(
        { packetId: packet.packetId },
        { $set: { expiresAt: new Date(packet.expiresAt) } },
      );
    await request(route + "/confirm", { pin: "9999" }, a, 401);
    const balance = async (token) =>
      (await request("/wallets/me", null, token)).wallet.balance;
    assert.equal(await balance(a), 4999);
    const confirm = () => request(route + "/confirm", { pin: "1234" }, a);
    const [x, y] = await Promise.all([confirm(), confirm()]);
    assert.equal(x.transactionId, y.transactionId);
    assert.equal((await confirm()).transactionId, x.transactionId);
    assert.equal(await balance(a), 4992);
    assert.equal(await balance(b), 1008);
    assert.equal(
      (await request("/transactions", null, a)).items.filter(
        (t) => t.clientTransactionId === packet.clientTransactionId,
      ).length,
      1,
    );
    console.log(
      "PASS process restart, authorization, concurrent and repeated confirmation",
    );
    await stop(backend);
    await start();
    const output = await mkdtemp(path.join(tmpdir(), "mesh-test-build-"));
    const build = child(
      ["node_modules/vite/bin/vite.js", "build", "--outDir", output],
      path.resolve("../client"),
    );
    assert.equal((await once(build, "exit"))[0], 0);
    web = child(
      [
        "node_modules/vite/bin/vite.js",
        "preview",
        "--outDir",
        output,
        "--host",
        "127.0.0.1",
        "--port",
        "14273",
        "--strictPort",
      ],
      path.resolve("../client"),
    );
    await ready(origin);
    let page = await browser();
    await page.goto(origin);
    page.on("pageerror", (e) => console.error(e.name, e.message));
    page.on("requestfailed", (r) =>
      console.log(
        "Network failure",
        new URL(r.url()).host,
        new URL(r.url()).pathname,
        r.failure()?.errorText,
        "API process",
        backend.exitCode,
      ),
    );
    page.on("response", (r) => {
      if (r.url().includes("/api/"))
        console.log("HTTP", new URL(r.url()).pathname, r.status());
    });
    async function sign(name) {
      await page.getByPlaceholder("you@example.com").fill(login(name).email);
      await page
        .getByPlaceholder("At least 8 characters")
        .fill(login(name).password);
      await page.getByRole("button", { name: /^Sign in/ }).click();
      await page.getByText("AVAILABLE DEMO BALANCE", { exact: true }).waitFor();
    }
    await sign("alice");
    await page.getByText("Live", { exact: true }).waitFor();
    await ctx.setOffline(true);
    await page.getByLabel("DEMO PIN", { exact: true }).fill("1234");
    await page.getByRole("button", { name: /^Send ₹/ }).click();
    await page.getByRole("button", { name: "Confirm payment" }).click();
    await page.getByText(/Payment queued offline/).waitFor();
    async function rows() {
      return page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const r = indexedDB.open("meshpay-offline-payments");
            r.onsuccess = () => {
              const q = r.result
                .transaction("offlinePayments")
                .objectStore("offlinePayments")
                .getAll();
              q.onsuccess = () => {
                resolve(q.result);
                r.result.close();
              };
              q.onerror = reject;
            };
          }),
      );
    }
    const [saved] = await rows();
    assert.ok(saved.encryptedPayload);
    assert.equal(saved.status, "QUEUED_OFFLINE");
    await ctx.close();
    page = await browser();
    await ctx.setOffline(true);
    await page.goto(origin);
    assert.equal(
      (await rows())[0].clientTransactionId,
      saved.clientTransactionId,
    );
    await ctx.setOffline(false);
    await page
      .getByText("PIN confirmation required", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: "Sign out" }).click();
    await sign("bob");
    assert.equal(await page.getByPlaceholder("Wallet PIN").count(), 0);
    assert.equal(await balance(b), 1008);
    await page.getByRole("button", { name: "Sign out" }).click();
    await sign("alice");
    await page.getByPlaceholder("Wallet PIN").fill("1234");
    await page.getByRole("button", { name: "Sync queued payments" }).click();
    for (let i = 0; i < 50 && (await rows())[0].status !== "SETTLED"; i++)
      await wait(250);
    assert.equal((await rows())[0].status, "SETTLED");
    assert.equal(await balance(b), 1258);
    console.log(
      "PASS real browser offline enqueue, restart, isolation, authenticated sync, socket",
    );
    await stop(backend);
    await start();
    const retryPacket = {
      ...packet,
      packetId: randomUUID(),
      clientTransactionId: randomUUID(),
      expiresAt: new Date(Date.now() + 300000).toISOString(),
    };
    await request("/simulation/packets", retryPacket, a);
    for (let i = 0; i < 2; i++)
      await request(
        "/simulation/packets/" + retryPacket.packetId + "/forward",
        {},
        a,
      );
    await page
      .getByRole("button", { name: /^⌁Offline mesh|Offline mesh$/ })
      .first()
      .click();
    await page
      .getByRole("button", { name: "BRIDGE · BRIDGE · active" })
      .click();
    const upload = page
      .locator("article")
      .filter({
        has: page.getByRole("heading", { name: retryPacket.packetId }),
      })
      .getByRole("button", { name: "Upload from BRIDGE" });
    const attempts = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/bridge/upload")) {
        attempts.push([Date.now(), r.postDataJSON().packetId]);
      }
    });
    await stop(backend);
    await upload.click();
    await page.waitForFunction(
      () => !document.querySelector("fieldset")?.disabled,
      {},
      { timeout: 50000 },
    );
    assert.equal(attempts.length, 6);
    for (let i = 1; i < 6; i++)
      assert.ok(attempts[i][0] - attempts[i - 1][0] >= 900 * 2 ** (i - 1));
    const first = page.waitForEvent("requestfailed", {
      predicate: (r) => r.url().endsWith("/bridge/upload"),
    });
    await upload.click();
    await first;
    await start();
    await page
      .getByRole("status")
      .filter({ hasText: "Simulation updated." })
      .waitFor();
    assert.ok(
      attempts.length > 5 &&
        attempts.every(([, id]) => id === retryPacket.packetId),
    );
    const persisted = (await topology()).packets.find(
      (p) => p.packetId === retryPacket.packetId,
    );
    assert.equal(
      persisted.clientTransactionId,
      retryPacket.clientTransactionId,
    );
    assert.equal(persisted.status, "PENDING_AUTHORIZATION");
    assert.equal(await balance(b), 1258);
    console.log(
      "PASS bridge backoff, exhaustion and recovery after actual outage",
    );
    await verifyRealtime({
      origin,
      base,
      page,
      a,
      b,
      db: mongoose.connection.db,
      request,
    });
  }
} finally {
  await ctx?.close();
  await stop(web);
  await stop(backend);
  if (mongoose.connection.name === db) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
