import { chromium } from "playwright-core";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
export async function verifyVisual({ origin, db, request, token }) {
  const folder = path.resolve("../docs/screenshots");
  await mkdir(folder, { recursive: true });
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    const issues = [];
    page.on("pageerror", (e) => {
      issues.push(e.message);
      console.error(e.stack);
    });
    page.on("dialog", (d) => d.accept());
    const shot = (name) =>
      page.screenshot({
        animations: "disabled",
        path: path.join(folder, name + ".png"),
      });
    await page.goto(origin);
    await page.getByPlaceholder("you@example.com").waitFor();
    await shot("landing-login");
    await page.getByLabel("Appearance").selectOption("dark");
    await shot("landing-login-dark");
    await page.getByLabel("Appearance").selectOption("light");
    await page
      .getByRole("button", { name: "Create an account", exact: true })
      .click();
    await shot("registration");
    await page.getByLabel("Appearance").selectOption("dark");
    await shot("registration-dark");
    await page.getByLabel("Appearance").selectOption("light");
    await page.reload();
    await page.getByRole("heading", { name: "Welcome back" }).waitFor();
    await db
      .collection("users")
      .updateOne(
        { email: "alice.demo@meshpay.local" },
        { $set: { role: "admin" } },
      );
    await page
      .getByPlaceholder("you@example.com")
      .fill("alice.demo@meshpay.local");
    await page
      .getByPlaceholder("At least 8 characters")
      .fill("DemoPassword123");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByText("Live", { exact: true }).waitFor();
    await page.getByLabel("DEMO PIN", { exact: true }).fill("1234");
    await page.getByRole("button", { name: /^Send ₹/ }).click();
    await page.getByRole("button", { name: "Confirm payment" }).click();
    await page
      .getByRole("heading", { name: "Payment receipt", exact: true })
      .waitFor();
    await shot("payment-receipt");
    await page.getByLabel("Appearance").selectOption("dark");
    await shot("payment-receipt-dark");
    const nodes = [];
    for (const type of ["SENDER", "RELAY", "BRIDGE"])
      nodes.push(
        (await request("/simulation/nodes", { name: type, type }, token))
          .nodeId,
      );
    for (let i = 1; i < nodes.length; i++)
      await request(
        "/simulation/nodes/" + nodes[i - 1] + "/connect",
        { target: nodes[i] },
        token,
      );
    for (const [width, height] of [
      [320, 568],
      [360, 800],
      [390, 844],
      [414, 896],
      [768, 1024],
      [1024, 768],
      [1366, 768],
      [1440, 900],
      [1920, 1080],
    ]) {
      await page.setViewportSize({ width, height });
      for (const theme of ["light", "dark"]) {
        await page.getByLabel("Appearance").selectOption(theme);
        for (const name of [
          "Overview",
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
          let nav = page.getByRole("navigation", {
            name: "Workspace",
            exact: true,
          });
          if (width <= 800) {
            await page
              .getByRole("button", { name: "More", exact: true })
              .click();
            nav = page.getByRole("navigation", { name: "More destinations" });
          }
          await nav.getByRole("button", { name, exact: true }).click();
          await page
            .getByRole("heading", {
              name: name === "Overview" ? "Wallet overview" : name,
              level: 1,
              exact: true,
            })
            .waitFor();
          if (name === "Admin") await page.locator(".metric-cards").waitFor();
          if (name === "Offline mesh")
            await page
              .getByRole("button", { name: "Select RELAY", exact: true })
              .waitFor();
          if (name === "Transactions")
            await page
              .locator("details summary")
              .filter({ hasText: "SETTLED" })
              .first()
              .waitFor();
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          );
          if (overflow > 1)
            issues.push(
              name + " " + width + " " + theme + " overflow " + overflow,
            );
          if (width === 1440 || (name === "Overview" && width === 390))
            await shot(name.replaceAll(" ", "-") + "-" + width + "-" + theme);
        }
      }
      console.log("Checked", width, height);
    }
    await page.getByRole("button", { name: "Toggle sidebar" }).click();
    assert.equal(await page.locator(".app-shell.compact").count(), 1);
    await page.reload();
    await page.getByRole("heading", { name: "Wallet overview" }).waitFor();
    assert.equal(await page.getByLabel("Appearance").inputValue(), "dark");
    const workspace = page.getByRole("navigation", {
      name: "Workspace",
      exact: true,
    });
    await workspace
      .getByRole("button", { name: "Wallet", exact: true })
      .click();
    const before = (await request("/wallets/me", null, token)).wallet.balance;
    await page.getByLabel("AMOUNT TO ADD").fill("25");
    await page.getByRole("button", { name: /Add demo funds/ }).click();
    await page.getByText(/25.00 demo funds added/).waitFor();
    assert.equal(
      (await request("/wallets/me", null, token)).wallet.balance,
      before + 25,
    );
    await workspace
      .getByRole("button", { name: "Beneficiaries", exact: true })
      .click();
    await page.getByLabel("Wallet VPA").fill("bob@demo");
    await page.getByLabel("Display name").fill("Test recipient");
    await page.getByRole("button", { name: "Add beneficiary" }).click();
    await page.getByRole("heading", { name: "Test recipient" }).waitFor();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByText("No saved beneficiaries.").waitFor();
    console.log(
      "PASS theme persistence, sidebar, wallet top-up and beneficiary creation/removal",
    );
    assert.deepEqual(issues, []);
  } finally {
    await browser.close();
  }
}
