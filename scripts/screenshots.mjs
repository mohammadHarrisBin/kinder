#!/usr/bin/env node
// Captures screenshots of the landing page and the registry flow with Playwright.
// The wallet is a small EIP-1193 test wallet injected into the page. It signs with
// the public Hardhat test key for account #1 (demo borrower) locally in this script
// and forwards other RPC calls to /api/rpc/local. No real wallet or real key is used.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { Wallet, getBytes } from "ethers";
import { LOCAL_KEYS } from "./local-keys.mjs";

const SITE = (process.env.REGISTRY_URL || "http://localhost:3000").replace(/\/$/, "");
const OUT = path.join(process.cwd(), "screenshots");
fs.mkdirSync(OUT, { recursive: true });

const deployment = JSON.parse(fs.readFileSync(path.join(process.cwd(), "deployments", "local.json"), "utf8"));
const borrower = new Wallet(LOCAL_KEYS.borrower);

function mockWallet({ account, chainId }) {
  const listeners = {};
  let currentChain = chainId;
  const emit = (event, ...args) => (listeners[event] || []).forEach((h) => h(...args));
  const forward = async (method, params) => {
    const res = await fetch("/api/rpc/local", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params: params || [] }),
    });
    const json = await res.json();
    if (json.error) throw new Error(json.error.message || "rpc error");
    return json.result;
  };
  window.ethereum = {
    isMetaMask: true,
    async request({ method, params }) {
      switch (method) {
        case "eth_requestAccounts":
        case "eth_accounts":
          return [account];
        case "eth_chainId":
          return currentChain;
        case "net_version":
          return String(Number.parseInt(currentChain, 16));
        case "personal_sign": {
          const data = params[0];
          return await window.__mockSign(data);
        }
        case "eth_sign": {
          const data = params[1];
          return await window.__mockSign(data);
        }
        case "wallet_switchEthereumChain":
        case "wallet_addEthereumChain": {
          currentChain = params[0].chainId;
          emit("chainChanged", currentChain);
          return null;
        }
        default:
          return await forward(method, params);
      }
    },
    on(event, handler) {
      (listeners[event] ||= []).push(handler);
    },
    removeListener(event, handler) {
      listeners[event] = (listeners[event] || []).filter((h) => h !== handler);
    },
  };
}

const browser = await chromium.launch();
const results = [];

async function shot(page, name, opts = {}) {
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, fullPage: opts.fullPage !== false });
  results.push(file);
  console.log("Saved", path.relative(process.cwd(), file));
}

// 1. Landing page (server-rendered with the live receipts from the demo).
{
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await context.newPage();
  await page.goto(SITE, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  await shot(page, "01-landing.png");
  await context.close();
}

// 2. Registry without a wallet in the browser.
{
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await context.newPage();
  await page.goto(`${SITE}/registry`, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  await shot(page, "02-registry-no-wallet.png");
  await context.close();
}

// 3. Registry flow with a test wallet.
{
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  await context.exposeFunction("__mockSign", async (hexMessage) => borrower.signMessage(getBytes(hexMessage)));
  await context.addInitScript(mockWallet, { account: borrower.address, chainId: "0x89" });
  const page = await context.newPage();
  page.on("pageerror", (err) => console.error("PAGE ERROR:", err.message));

  await page.goto(`${SITE}/registry`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Connect wallet" }).first().click();
  await page.getByRole("heading", { name: "Wrong network" }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  await shot(page, "03-registry-wrong-network.png");

  // Switch from chain 137 to the local test chain.
  await page.getByRole("button", { name: "Switch to Local test chain" }).click();
  await page.locator(".position-card").first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(500);
  await shot(page, "04-registry-position.png");

  // Remove the position with a signed removal request.
  await page.getByRole("button", { name: "Remove" }).first().click();
  await page.getByRole("heading", { name: "No positions registered yet" }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(300);
  await shot(page, "05-registry-removed.png");

  // Register again through the form: fill the local market, accept consent, sign.
  await page.getByRole("button", { name: "Fill the local test market" }).click();
  await page.locator("#market").waitFor();
  const marketValue = await page.locator("#market").inputValue();
  if (!marketValue) throw new Error("Local market was not filled");
  await page.getByRole("checkbox").check();
  const consentText = await page.locator(".consent-box").innerText();
  if (!consentText.includes("registry consent")) throw new Error("Consent text not shown");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
  await shot(page, "06-registry-register-form.png");

  await page.getByRole("button", { name: "Sign consent and register" }).click();
  await page.getByText("Position registered. Kinder now watches it for cashback.").waitFor({ timeout: 20000 });
  await page.locator(".position-card").first().waitFor({ timeout: 20000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(600);
  await shot(page, "07-registry-registered.png");

  // The landing page after the flow.
  await page.goto(SITE, { waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  await shot(page, "08-landing-live-receipts.png", { fullPage: true });

  await context.close();
}

await browser.close();
console.log(`\n${results.length} screenshots saved in screenshots/`);
