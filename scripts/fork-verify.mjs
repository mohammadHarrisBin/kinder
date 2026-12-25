#!/usr/bin/env node
// Checks the fork liquidation receipts for both positions (large 50% close, small
// 100% close), checks balances and events, and records data/fork-proof.json.
// Run after the bot has liquidated the fork positions.
import fs from "node:fs";
import path from "node:path";
import { Contract, Interface, JsonRpcProvider } from "ethers";

const ROOT = process.cwd();
const FORK_RPC = process.env.BASE_SEPOLIA_FORK_RPC_URL || "http://127.0.0.1:8546";
const SITE = (process.env.REGISTRY_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const FORK_CHAIN_ID = 31338;
const DATA_PROVIDER = "0xBc9f5b7E248451CdD7cA54e717a2BFe1F32b566b";
const before = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "fork-proof-before.json"), "utf8"));
const ownerConfig = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "owner.config.json"), "utf8"));

const ERC20_ABI = ["function balanceOf(address) view returns (uint256)"];
const DATA_PROVIDER_ABI = [
  "function getUserReserveData(address asset, address user) view returns (uint256 currentATokenBalance, uint256 currentStableDebt, uint256 currentVariableDebt, uint256 principalStableDebt, uint256 scaledVariableDebt, uint256 stableBorrowRate, uint256 liquidityRate, uint256 stableRateLastUpdated, bool usageAsCollateralEnabled)",
];
const EVENTS_ABI = [
  "event LiquidationExecuted(address indexed borrower, address indexed keeper, address indexed market, address collateralAsset, address debtAsset, uint256 debtRepaid, uint256 collateralSeized, uint256 profit, uint256 refund, uint256 ownerFee)",
];
const eventsInterface = new Interface(EVENTS_ABI);

function fmt(raw, decimals, digits = 6) {
  return (Number(BigInt(raw)) / 10 ** decimals).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function nearlyHalf(debtRepaid, debtBefore) {
  // 50% close, with a 1% tolerance for interest accrued between setup and liquidation.
  const twice = debtRepaid * 2n;
  const diff = twice > debtBefore ? twice - debtBefore : debtBefore - twice;
  return diff * 100n <= debtBefore;
}

async function main() {
  const provider = new JsonRpcProvider(FORK_RPC, FORK_CHAIN_ID, { staticNetwork: true, cacheTimeout: -1 });
  if (!Array.isArray(before.positions) || before.positions.length === 0) {
    throw new Error("data/fork-proof-before.json has no positions. Run `npm run fork:setup` first.");
  }
  const api = await fetch(`${SITE}/api/receipts`).then((r) => r.json());
  const allReceipts = api.receipts || [];

  const usdc = new Contract(before.debtAsset, ERC20_ABI, provider);
  const wbtc = new Contract(before.collateralAsset, ERC20_ABI, provider);
  const dataProvider = new Contract(DATA_PROVIDER, DATA_PROVIDER_ABI, provider);
  const ownerUsdcBefore = BigInt(before.ownerUsdcBefore);
  const liquidatorUsdcBefore = BigInt(before.liquidatorUsdcBefore);
  const usdcAfterAll = BigInt(await usdc.balanceOf(before.owner));
  const liquidatorAfter = BigInt(await usdc.balanceOf(before.liquidator));

  const results = [];
  let totalOwnerFee = 0n;
  let totalRefund = 0n;
  for (const pos of before.positions) {
    const receipts = allReceipts
      .filter((r) => Number(r.chainId) === FORK_CHAIN_ID && r.borrower.toLowerCase() === pos.borrower.toLowerCase())
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    if (receipts.length === 0) throw new Error(`No fork receipt saved for ${pos.kind} borrower yet. Run the bot first.`);
    // The latest receipt for this borrower must be from this run (created after setup).
    const receipt = receipts[0];
    if (Date.parse(receipt.createdAt) < Date.parse(before.recordedAt)) {
      throw new Error(`No new receipt for ${pos.kind} since fork setup. Run the bot first.`);
    }
    const txReceipt = await provider.getTransactionReceipt(receipt.txHash);
    if (!txReceipt || txReceipt.status !== 1) throw new Error(`${pos.kind} liquidation transaction not found or failed on the fork`);
    const tx = await provider.getTransaction(receipt.txHash);
    let event = null;
    for (const log of txReceipt.logs) {
      if (log.address.toLowerCase() !== before.liquidator.toLowerCase()) continue;
      try {
        const parsed = eventsInterface.parseLog({ topics: log.topics, data: log.data });
        if (parsed && parsed.name === "LiquidationExecuted") {
          event = parsed.args;
          break;
        }
      } catch {
        // Not our event.
      }
    }
    if (!event) throw new Error(`${pos.kind}: LiquidationExecuted event not found`);

    const borrowerUsdcAfter = BigInt(await usdc.balanceOf(pos.borrower));
    const borrowerWbtcAfter = BigInt(await wbtc.balanceOf(pos.borrower));
    // Balance right before the liquidation block (includes the USDC the borrower
    // borrowed during setup). Compare with the balance after the same transaction.
    const borrowerUsdcBeforeLiq = BigInt(
      await usdc.balanceOf(pos.borrower, { blockTag: Math.max(0, receipt.blockNumber - 1) }),
    );
    const borrowerUsdcDelta = borrowerUsdcAfter - borrowerUsdcBeforeLiq;
    const profit = BigInt(event.profit.toString());
    const refund = BigInt(event.refund.toString());
    const ownerFee = BigInt(event.ownerFee.toString());
    const expectedRefund = (profit * BigInt(ownerConfig.refundShareBps)) / 10_000n;
    const debtAfter = BigInt((await dataProvider.getUserReserveData(before.debtAsset, pos.borrower))[2]);
    const debtBefore = BigInt(pos.usdcDebtBefore);
    const debtRepaid = BigInt(event.debtRepaid.toString());

    const isSmall = pos.kind === "small";
    const checks = {
      status1: txReceipt.status === 1,
      refundIsHalfOfProfit: refund === expectedRefund,
      refundPlusFeeEqualsProfit: refund + ownerFee === profit,
      borrowerReceivedRefundInSameTx: borrowerUsdcDelta === refund,
      receiptMatchesEvent: receipt.refund === event.refund.toString() && receipt.profit === event.profit.toString(),
      fullClose: isSmall ? debtAfter === 0n : true,
      fullCloseRepaidAtLeastDebtBefore: isSmall ? debtRepaid >= debtBefore : true,
      partialCloseLeftDebt: isSmall ? true : debtAfter > 0n,
      partialCloseIsHalf: isSmall ? true : nearlyHalf(debtRepaid, debtBefore),
    };
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    if (failed.length) throw new Error(`${pos.kind} proof checks failed: ${failed.join(", ")}`);

    totalOwnerFee += ownerFee;
    totalRefund += refund;
    const gasUsed = BigInt(txReceipt.gasUsed);
    const gasPrice = txReceipt.gasPrice ?? tx.gasPrice ?? 0n;
    const gasCostWei = gasUsed * gasPrice;
    const closeKind = isSmall ? "100% close (small loan)" : "50% close (large loan)";

    results.push({
      ...pos,
      closeKind,
      liquidationTxHash: receipt.txHash,
      liquidationBlock: receipt.blockNumber,
      gasUsed: gasUsed.toString(),
      gasPriceWei: gasPrice.toString(),
      gasCostWei: gasCostWei.toString(),
      gasCostEth: (Number(gasCostWei) / 1e18).toString(),
      event: {
        borrower: event.borrower,
        keeper: event.keeper,
        market: event.market,
        collateralAsset: event.collateralAsset,
        debtAsset: event.debtAsset,
        debtRepaid: event.debtRepaid.toString(),
        collateralSeized: event.collateralSeized.toString(),
        profit: profit.toString(),
        refund: refund.toString(),
        ownerFee: ownerFee.toString(),
      },
      balancesAfter: {
        borrowerUsdc: borrowerUsdcAfter.toString(),
        borrowerWbtc: borrowerWbtcAfter.toString(),
        debtAfter: debtAfter.toString(),
      },
      deltas: {
        borrowerUsdcBeforeLiquidation: borrowerUsdcBeforeLiq.toString(),
        borrowerUsdc: borrowerUsdcDelta.toString(),
        borrowerWbtc: (borrowerWbtcAfter - BigInt(pos.borrowerWbtcBefore)).toString(),
      },
      checks,
      receiptSaved: true,
      receiptExplorerUrl: receipt.explorerUrl,
    });
  }

  const ownerDelta = usdcAfterAll - ownerUsdcBefore;
  const liquidatorDelta = liquidatorAfter - liquidatorUsdcBefore;
  const globalChecks = {
    ownerReceivedAllFees: ownerDelta === totalOwnerFee,
    liquidatorKeptNothing: liquidatorDelta === 0n,
  };
  const failedGlobal = Object.entries(globalChecks).filter(([, ok]) => !ok).map(([k]) => k);
  if (failedGlobal.length) throw new Error(`Global proof checks failed: ${failedGlobal.join(", ")}`);

  const report = {
    ...before,
    verifiedAt: new Date().toISOString(),
    positions: results,
    totals: {
      refund: totalRefund.toString(),
      ownerFee: totalOwnerFee.toString(),
      ownerUsdcBefore: ownerUsdcBefore.toString(),
      ownerUsdcAfter: usdcAfterAll.toString(),
      ownerUsdcDelta: ownerDelta.toString(),
      liquidatorUsdcBefore: liquidatorUsdcBefore.toString(),
      liquidatorUsdcAfter: liquidatorAfter.toString(),
      liquidatorUsdcDelta: liquidatorDelta.toString(),
    },
    globalChecks,
  };
  fs.writeFileSync(path.join(ROOT, "data", "fork-proof.json"), JSON.stringify(report, null, 2) + "\n");

  console.log("");
  for (const r of results) {
    console.log(`== ${r.kind.toUpperCase()} loan: ${r.closeKind} ==`);
    console.log(`Liquidation tx (fork): ${r.liquidationTxHash}`);
    console.log(`Block: ${r.liquidationBlock}  gasUsed: ${r.gasUsed}  gasCost: ${r.gasCostEth} ETH (fork ETH)`);
    console.log(`Borrower USDC right before liquidation: ${fmt(r.deltas.borrowerUsdcBeforeLiquidation, 6)}  after: ${fmt(r.balancesAfter.borrowerUsdc, 6)}  delta: +${fmt(r.deltas.borrowerUsdc, 6)} USDC`);
    console.log(`Debt repaid:      ${fmt(r.event.debtRepaid, 6)} USDC  (debt before ${fmt(r.usdcDebtBefore, 6)}, after ${fmt(r.balancesAfter.debtAfter, 6)})`);
    console.log(`Collateral seized: ${fmt(r.event.collateralSeized, 8, 8)} WBTC`);
    console.log(`Profit:           ${fmt(r.event.profit, 6)} USDC`);
    console.log(`Borrower refund:  ${fmt(r.event.refund, 6)} USDC (${ownerConfig.refundShareBps / 100}%)`);
    console.log(`Owner fee:        ${fmt(r.event.ownerFee, 6)} USDC`);
    console.log(`Checks: ${JSON.stringify(r.checks)}`);
    console.log("");
  }
  console.log(`Owner USDC before: ${fmt(before.ownerUsdcBefore, 6)}  after: ${fmt(usdcAfterAll.toString(), 6)}  delta: +${fmt(ownerDelta.toString(), 6)} USDC (sum of fees ${fmt(totalOwnerFee.toString(), 6)})`);
  console.log(`Liquidator USDC before: ${before.liquidatorUsdcBefore}  after: ${liquidatorAfter.toString()}`);
  console.log(`Global checks: ${JSON.stringify(globalChecks)}`);
  console.log("Wrote data/fork-proof.json");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
