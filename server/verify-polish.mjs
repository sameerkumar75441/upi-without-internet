import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { chromium, firefox, webkit } from "playwright-core";
import lighthouse from "lighthouse";
import desktop from "lighthouse/core/config/desktop-config.js";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const login = async (page) => {
  await page
    .getByPlaceholder("you@example.com")
    .fill("alice.demo@meshpay.local");
  await page.getByPlaceholder("At least 8 characters").fill("DemoPassword123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByText("AVAILABLE DEMO BALANCE", { exact: true }).waitFor();
};
async function checkPages(page, axe) {
  const more = page.getByRole("button", { name: "More", exact: true });
  for (const theme of ["light", "dark"]) {
    await page.getByLabel("Appearance").selectOption(theme);
    for (const name of [
      "Send money",
      "Wallet",
      "Transactions",
      "Beneficiaries",
      "Offline queue",
      "Offline mesh",
      "Notifications",
      "Profile",
      "Admin",
    ]) {
      await more.click();
      await page
        .getByRole("navigation", { name: "More destinations" })
        .getByRole("button", { name, exact: true })
        .click();
      await page
        .getByRole("heading", { name, level: 1, exact: true })
        .waitFor();
      if (name === "Admin") await page.locator(".metric-cards").waitFor();
      if (name === "Transactions" && theme === "light") {
        const terms = [];
        const listen = (r) => {
          const u = new URL(r.url());
          if (u.pathname.endsWith("/transactions"))
            terms.push(u.searchParams.get("q"));
        };
        page.on("request", listen);
        const field = page.getByRole("searchbox");
        const response = page.waitForResponse(
          (r) => new URL(r.url()).searchParams.get("q") === "filter.0",
        );
        await field.pressSequentially("filter.0", { delay: 15 });
        await response;
        page.off("request", listen);
        // Socket-driven refreshes may repeat the completed search. Intermediate keystrokes must remain local.
        assert.deepEqual([...new Set(terms.filter(Boolean))], ["filter.0"]);
        await field.fill("");
      }
      await axe(page, name + " " + theme);
    }
  }
}
async function filters({ request, db, token }) {
  const sender = (await request("/wallets/me", null, token)).wallet;
  const wallets = await db.collection("wallets").find({}).toArray();
  const a = wallets.find((w) => w.vpa === sender.vpa),
    b = wallets.find((w) => w.vpa !== a.vpa);
  const rows = Array.from({ length: 27 }, (_, i) => ({
    senderWalletId: a._id,
    receiverWalletId: b._id,
    senderVpa: a.vpa,
    receiverVpa: b.vpa,
    channel: "ONLINE",
    status: "SETTLED",
    amount: 1,
    transactionId: "filter." + i,
    clientTransactionId: "fixture-" + i,
    createdAt: new Date(Date.UTC(2026, 0, i + 1)),
  }));
  await db
    .collection("transactions")
    .insertMany([
      ...rows,
      {
        ...rows[0],
        senderWalletId: b._id,
        receiverWalletId: b._id,
        transactionId: "filter.private",
        clientTransactionId: "private",
      },
    ]);
  const query =
    "/transactions?q=FILTER.&channel=ONLINE&direction=Sent&status=SETTLED&from=2026-01-01&until=2026-01-26&limit=20";
  const first = await request(query, null, token),
    second = await request(query + "&page=2", null, token);
  assert.equal(first.pagination.total, 26);
  assert.equal(second.items.length, 6);
  assert.equal(second.items.at(-1).transactionId, "filter.0");
  for (const suffix of [
    "q=filter.private",
    "q=filter.*",
    "direction=Received",
    "channel=OFFLINE",
    "status=FAILED",
  ])
    assert.equal(
      (await request("/transactions?" + suffix, null, token)).pagination.total,
      0,
    );
  await request("/transactions?from=2026-02-31", null, token, 400);
  console.log(
    "PASS filtered totals, cross-page search, ownership, direction, dates, combined filters and literal punctuation",
  );
}
export async function verifyPolish(options) {
  const { origin } = options;
  const only = process.env.POLISH_CHECK;
  if (!only) await filters(options);
  const audits = [];
  if (!only || only === "axe" || only === "browser")
    await options.db
      .collection("users")
      .updateOne(
        { email: "alice.demo@meshpay.local" },
        { $set: { role: "admin" } },
      );
  async function axe(page, label) {
    await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    const violations = await page.evaluate(async () =>
      (
        await window.axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
        })
      ).violations.map((v) => ({
        id: v.id,
        nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 14),
      })),
    );
    console.log("AXE", label, JSON.stringify(violations));
    audits.push(...violations);
  }
  if (!only || only === "browser" || only === "axe")
    for (const [name, engine, args] of [
      ["Edge", chromium, { channel: "msedge" }],
      ["Chromium", chromium, {}],
      ["Firefox", firefox, {}],
      ["WebKit", webkit, {}],
    ]) {
      if (only === "axe" && name !== "Edge") continue;
      let browser;
      try {
        browser = await engine.launch({ headless: true, ...args });
        const ctx = await browser.newContext({
          viewport: { width: 390, height: 844 },
          reducedMotion: "reduce",
        });
        const page = await ctx.newPage();
        let cancel = false;
        page.on("dialog", (dialog) =>
          cancel ? dialog.dismiss() : dialog.accept(),
        );
        await page.goto(origin);
        await page.getByPlaceholder("you@example.com").waitFor();
        await page.keyboard.press("Tab");
        assert.ok(await page.locator(":focus-visible").count());
        if (name === "Edge") await axe(page, "landing");
        assert.equal(
          await page.evaluate(
            () => matchMedia("(prefers-reduced-motion: reduce)").matches,
          ),
          true,
        );
        await login(page);
        await page.getByLabel("Appearance").selectOption("dark");
        if (name === "Edge") await axe(page, "overview dark");
        await page.getByRole("button", { name: "More", exact: true }).click();
        await page
          .getByRole("navigation", { name: "More destinations" })
          .getByRole("button", { name: "Send money", exact: true })
          .click();
        await page.getByLabel("DEMO PIN", { exact: true }).fill("1234");
        const submitPayment = page.getByRole("button", { name: /^Send ₹/ });
        await submitPayment.focus();
        await submitPayment.press("Enter");
        await page
          .getByRole("button", { name: "Cancel", exact: true })
          .press("Escape");
        assert.equal(
          await submitPayment.evaluate((el) => el === document.activeElement),
          true,
        );
        await submitPayment.press("Enter");
        await page.getByRole("button", { name: "Confirm payment" }).click();
        await page
          .getByRole("heading", { name: "Payment receipt", exact: true })
          .waitFor();
        await page
          .getByRole("status")
          .filter({ hasText: /settled/i })
          .first()
          .waitFor();
        await page.getByRole("button", { name: "Back to overview" }).click();
        await page.getByLabel("Appearance").selectOption("light");
        if (name === "Edge") await axe(page, "overview light");
        await page.evaluate(() => navigator.serviceWorker.ready);
        await ctx.setOffline(true);
        await page.getByLabel("DEMO PIN", { exact: true }).fill("1234");
        await page.getByRole("button", { name: /^Send ₹/ }).click();
        await page.getByRole("button", { name: "Confirm payment" }).click();
        await page
          .getByText(/Payment queued offline\./)
          .first()
          .waitFor();
        const count = await page.evaluate(
          () =>
            new Promise((resolve, reject) => {
              const open = indexedDB.open("meshpay-offline-payments");
              open.onsuccess = () => {
                const q = open.result
                  .transaction("offlinePayments")
                  .objectStore("offlinePayments")
                  .count();
                q.onsuccess = () => resolve(q.result);
                q.onerror = reject;
              };
              open.onerror = reject;
            }),
        );
        assert.equal(count, 1);
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        if (name === "Edge") {
          await ctx.setOffline(false);
          await checkPages(page, axe);
          await page.setViewportSize({ width: 1440, height: 900 });
          await page
            .getByRole("navigation", { name: "Workspace", exact: true })
            .getByRole("button", { name: "Overview", exact: true })
            .click();
          for (const theme of ["light", "dark"]) {
            await page.getByLabel("Appearance").selectOption(theme);
            await axe(page, "desktop overview " + theme);
          }
        }
        console.log("BROWSER PASS", name);
      } catch (e) {
        console.log("BROWSER INCOMPLETE", name, e.message.slice(0, 600));
        process.exitCode = 1;
      } finally {
        await browser?.close();
      }
    }
  if (!only || only === "lh") {
    const profile = await mkdtemp(path.join(tmpdir(), "mesh-lh-"));
    const ctx = await chromium.launchPersistentContext(profile, {
      channel: "msedge",
      headless: true,
      args: ["--remote-debugging-port=0"],
    });
    try {
      const port = Number(
        (
          await readFile(path.join(profile, "DevToolsActivePort"), "utf8")
        ).split("\n")[0],
      );
      const puppeteer = require("puppeteer-core");
      const debuggerBrowser = await puppeteer.connect({
        browserURL: "http://127.0.0.1:" + port,
      });
      const auditedPage = await debuggerBrowser.newPage();
      try {
        for (const screen of ["landing", "overview"]) {
          if (screen === "overview") {
            const page = await ctx.newPage();
            await page.goto(origin);
            await login(page);
          }
          for (const mode of ["mobile", "desktop"]) {
            const onlyCategories = [
              "performance",
              "accessibility",
              "best-practices",
              ...(screen === "landing" ? ["seo"] : []),
            ];
            const { lhr } = await lighthouse(
              origin,
              {
                port,
                logLevel: "error",
                onlyCategories,
                disableStorageReset: true,
              },
              mode === "desktop" ? desktop : undefined,
              auditedPage,
            );
            if (lhr.runtimeError) throw Error(lhr.runtimeError.message);
            const heading = await auditedPage.$eval(
              "h1",
              (el) => el.textContent,
            );
            assert.equal(
              heading,
              screen === "overview"
                ? "Wallet overview"
                : "Payments beyond the signal.",
            );
            console.log(
              "METRICS",
              screen,
              mode,
              "LCP",
              lhr.audits["largest-contentful-paint"].displayValue,
              "CLS",
              lhr.audits["cumulative-layout-shift"].displayValue,
            );
            console.log(
              "LIGHTHOUSE",
              screen,
              mode,
              JSON.stringify(
                Object.fromEntries(
                  onlyCategories.map((k) => [
                    k,
                    Math.round(lhr.categories[k].score * 100),
                  ]),
                ),
              ),
            );
          }
        }
      } finally {
        await auditedPage.close();
        await debuggerBrowser.disconnect();
      }
    } finally {
      await ctx.close();
    }
  }
  if (audits.length) process.exitCode = 1;
}
