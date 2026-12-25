#!/usr/bin/env node
// Real Base Sepolia end-to-end setup for the test wallet:
// 1. Mints test USDC and test USDT from the open Aave Base Sepolia faucet.
// 2. Supplies a small amount of USDC as collateral on Aave v3 and borrows a small
//    amount of USDT (variable rate), so the wallet has a real Aave v3 position.
// 3. Registers that position in the Kinder registry through the API, with a signed
//    consent message from the wallet (the same signature the /registry page asks for).
//
// Needs BASE_SEPOLIA_RPC_URL, DEPLOYER_PRIVATE_KEY (test wallet only), REGISTRY_URL.
// Spends test ETH gas only. Usage: npm run e2e:base-sepolia
import { Contract, JsonRpcProvider, Wallet, getAddress } from "ethers";

const ROOT = process.cwd();
const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org";
const privateKey = process.env.DEPLOYER_PRIVATE_KEY || "";
const registryUrl = (process.env.REGISTRY_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
if (!privateKey) throw new Error("Set DEPLOYER_PRIVATE_KEY (the throwaway Base Sepolia test wallet)");

const CHAIN_ID = 84532;
const POOL = "0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27";
const FAUCET = "0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc";
const USDC = "0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f";
const USDT = "0x0a215D8ba66387DCA84B284D18c3B4ec3de6E54a";
const COLLATERAL_AMOUNT = 100_000_000n; // 100 USDC (6 decimals)
const BORROW_AMOUNT = 25_000_000n; // 25 USDT (6 decimals)

const FAUCET_ABI = ["function mint(address token, address to, uint256 amount)"];
const ERC20_ABI = [
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
];
const POOL_ABI = [
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)",
  "function setUserUseReserveAsCollateral(address asset, bool useAsCollateral)",
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)",
  "function FLASHLOAN_PREMIUM_TOTAL() view returns (uint128)",
];
const DATA_PROVIDER_ABI = [
  "function getUserReserveData(address asset, address user) view returns (uint256 currentATokenBalance, uint256 currentStableDebt, uint256 currentVariableDebt, uint256 principalStableDebt, uint256 scaledVariableDebt, uint256 stableBorrowRate, uint256 liquidityRate, uint256 stableRateLastUpdated, bool usageAsCollateralEnabled)",
];

const CONSENT_VERSION = "kinder-registry-v1";
function consentMessage({ wallet, chainId, chainName, protocol, market, collateralAsset, debtAsset, marketId, refundShareBps }) {
  const pct = refundShareBps / 100;
  const share = Number.isInteger(pct) ? String(pct) : pct.toFixed(2);
  return [
    `Kinder registry consent (${CONSENT_VERSION})`,
    "",
    "I ask Kinder to watch this lending position and claim cashback for it.",
    "",
    `Wallet: ${wallet}`,
    `Network: ${chainName} (${chainId})`,
    `Protocol: ${protocol === "morpho" ? "Morpho" : "Aave v3"}`,
    `Market: ${market || "(none)"}`,
    `Collateral asset: ${collateralAsset || "(none)"}`,
    `Debt asset: ${debtAsset || "(none)"}`,
    `Market id: ${marketId || "(none)"}`,
    "",
    `Only this position gets cashback. Kinder may liquidate it when it is unhealthy.`,
    `Kinder refunds ${share}% of its liquidation profit to my wallet.`,
    "I can remove this position at any time.",
  ].join("\n");
}

async function send(label, txPromise) {
  const tx = await txPromise;
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error(`${label} failed: ${tx.hash}`);
  console.log(`${label}: tx=${receipt.hash} block=${receipt.blockNumber}`);
  return receipt;
}

async function main() {
  const provider = new JsonRpcProvider(rpcUrl, CHAIN_ID, { staticNetwork: true });
  const wallet = new Wallet(privateKey, provider);
  const address = getAddress(wallet.address);
  const chainId = Number((await provider.getNetwork()).chainId);
  if (chainId !== CHAIN_ID) throw new Error(`Wrong chain: ${chainId}`);
  console.log(`Wallet: ${address}`);
  console.log(`RPC: ${rpcUrl}`);

  const faucet = new Contract(FAUCET, FAUCET_ABI, wallet);
  const usdc = new Contract(USDC, ERC20_ABI, wallet);
  const usdt = new Contract(USDT, ERC20_ABI, wallet);
  const pool = new Contract(POOL, POOL_ABI, wallet);
  const dataProvider = new Contract("0xBc9f5b7E248451CdD7cA54e717a2BFe1F32b566b", DATA_PROVIDER_ABI, provider);

  const usdcBalance = await usdc.balanceOf(address);
  const usdtBalance = await usdt.balanceOf(address);
  console.log(`Before: ${usdcBalance} USDC-units, ${usdtBalance} USDT-units`);

  // 1. Faucet: mint test tokens when needed (open faucet, max 10,000 tokens per call).
  if (usdcBalance < COLLATERAL_AMOUNT) {
    await send("faucet mint 500 USDC", faucet.mint(USDC, address, 500_000_000n));
  }
  if (usdtBalance < BORROW_AMOUNT) {
    await send("faucet mint 100 USDT", faucet.mint(USDT, address, 100_000_000n));
  }

  // 2. Approve the pool if needed.
  if ((await usdc.allowance(address, POOL)) < COLLATERAL_AMOUNT) {
    await send("approve USDC", usdc.approve(POOL, COLLATERAL_AMOUNT));
  }

  // 3. Supply USDC collateral (only if not already supplied), then borrow USDT.
  const reserve = await dataProvider.getUserReserveData(USDC, address);
  if (BigInt(reserve[0]) < COLLATERAL_AMOUNT) {
    await send("Aave supply 100 USDC", pool.supply(USDC, COLLATERAL_AMOUNT, address, 0));
  }
  const collateralEnabled = (await dataProvider.getUserReserveData(USDC, address))[8];
  if (!collateralEnabled) {
    await send("use USDC as collateral", pool.setUserUseReserveAsCollateral(USDC, true));
  }
  const usdtReserve = await dataProvider.getUserReserveData(USDT, address);
  if (BigInt(usdtReserve[2]) === 0n) {
    await send("Aave borrow 25 USDT (variable)", pool.borrow(USDT, BORROW_AMOUNT, 2, 0, address));
  }

  const account = await pool.getUserAccountData(address);
  console.log(`Aave position: collateral=${account[0]} USD-base, debt=${account[1]} USD-base, healthFactor=${account[5]}`);
  if (BigInt(account[5]) === 0n) throw new Error("Aave position has no health factor");

  // 4. Register the position through the registry API with signed consent.
  const lowered = {
    wallet: address,
    chainId: CHAIN_ID,
    chainName: "Base Sepolia",
    protocol: "aave-v3",
    market: POOL,
    collateralAsset: USDC,
    debtAsset: USDT,
    marketId: "",
    refundShareBps: 5000,
  };
  const text = consentMessage(lowered);
  const signature = await wallet.signMessage(text);
  const res = await fetch(`${registryUrl}/api/registry`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      wallet: lowered.wallet,
      chainId: lowered.chainId,
      protocol: lowered.protocol,
      market: lowered.market,
      collateralAsset: lowered.collateralAsset,
      debtAsset: lowered.debtAsset,
      signature,
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Registry refused the entry (${res.status}): ${JSON.stringify(body)}`);
  console.log(`Registry entry saved: id=${body.entry.id} wallet=${body.entry.wallet}`);
  if (body.entry.consentText !== text) {
    throw new Error("Server consent text differs from the signed text");
  }

  console.log(`Aave account data healthFactor=${account[5].toString()}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
