#!/usr/bin/env node
// Round 6 proof setup on the local Base Sepolia fork (chain 31338, RPC :8546).
//
// The public Base Sepolia testnet cannot be pushed below 1.00 honestly: the Aave
// oracle reads Chainlink feeds that only Chainlink can update, and borrowing to the
// LTV limit always leaves a health factor buffer above 1.00 (see docs/LAUNCH.md 1c).
// So the full path runs on a local fork of Base Sepolia with the real Kinder
// contracts and the real Aave v3 + Uniswap v3 state.
//
// This script sets up TWO unhealthy positions so both close sizes can be proven:
//   - large loan (Hardhat #1): 0.06 WBTC (~$2,700) collateral, ~$2,200 USDC debt.
//     Both reserve sides are over $2,000 and HF > 0.95, so Aave v3.3 allows only the
//     default 50% close.
//   - small loan (Hardhat #2): 0.02 WBTC (~$907) collateral, ~$735 USDC debt. The
//     reserve debt and collateral are under $2,000, so Aave v3.3 allows a 100% close
//     (and a 50% close would revert with MustNotLeaveDust).
//
// Steps:
//   1. Move test WBTC on the fork so both borrowers have their collateral.
//   2. As the Aave pool admin on the fork only, raise the WBTC supply cap from 175
//      to 200 WBTC (the testnet cap is full at 174.99993 WBTC).
//   3. Each borrower supplies WBTC and borrows USDC to the LTV limit (~1.02 HF).
//   4. Deploy MockAggregator with the WBTC price 4.5% lower than Chainlink and point
//      the Aave oracle's WBTC source at it (fork only, as the pool admin).
//      Health factor drops to ~0.977 (below 1.00, above 0.95).
//   5. Register both positions through the registry API with signed consent.
//
// Writes data/fork-proof-before.json. Then run the bot (`node bot/src/index.js`) to
// liquidate both, and `npm run fork:verify` to record the result.
import fs from "node:fs";
import path from "node:path";
import { Contract, ContractFactory, JsonRpcProvider, JsonRpcSigner, Wallet, getAddress } from "ethers";
import { consentMessage } from "../bot/src/consent.js";
import { LOCAL_KEYS } from "./local-keys.mjs";

const ROOT = process.cwd();
const FORK_RPC = process.env.BASE_SEPOLIA_FORK_RPC_URL || "http://127.0.0.1:8546";
const SITE = (process.env.REGISTRY_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const FORK_CHAIN_ID = 31338;
const ownerConfig = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "owner.config.json"), "utf8"));
const chains = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "chains.json"), "utf8"));
const deployment = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", "base-sepolia-fork.json"), "utf8"));
const forkChain = chains[String(FORK_CHAIN_ID)];

const POOL = "0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27";
const DATA_PROVIDER = "0xBc9f5b7E248451CdD7cA54e717a2BFe1F32b566b";
const AAVE_ORACLE = "0x943b0dE18d4abf4eF02A85912F8fc07684C141dF";
const ACL_ADMIN = "0x956DE559DFc27678FD69d4f49f485196b50BDD0F"; // Aave PoolAddressesProvider owner on Base Sepolia (pool admin role)
const FAUCET = "0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc";
const WBTC = "0x54114591963CF60EF3aA63bEfD6eC263D98145a4"; // 8 decimals
const USDC = "0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f"; // 6 decimals
const PRICE_DROP_BPS = 450; // 4.5% lower WBTC price

const POSITIONS = [
  {
    kind: "large",
    label: "large loan over $2,000 (50% close)",
    walletKey: LOCAL_KEYS.borrower,
    collateralAmount: 6_000_000n, // 0.06 WBTC
  },
  {
    kind: "small",
    label: "small loan under $2,000 (100% close)",
    walletKey: LOCAL_KEYS.borrower2,
    collateralAmount: 2_000_000n, // 0.02 WBTC
  },
];

const FAUCET_ABI = ["function mint(address token, address to, uint256 amount)"];
const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
];
const POOL_ABI = [
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)",
  "function setUserUseReserveAsCollateral(address asset, bool useAsCollateral)",
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)",
  "function ADDRESSES_PROVIDER() view returns (address)",
];
const DATA_PROVIDER_ABI = [
  "function getUserReserveData(address asset, address user) view returns (uint256 currentATokenBalance, uint256 currentStableDebt, uint256 currentVariableDebt, uint256 principalStableDebt, uint256 scaledVariableDebt, uint256 stableBorrowRate, uint256 liquidityRate, uint256 stableRateLastUpdated, bool usageAsCollateralEnabled)",
  "function getReserveTokensAddresses(address asset) view returns (address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress)",
];
const ORACLE_ABI = [
  "function getAssetPrice(address) view returns (uint256)",
  "function getSourceOfAsset(address) view returns (address)",
  "function setAssetSources(address[] assets, address[] sources)",
];
const AToken_ABI = ["function totalSupply() view returns (uint256)"];

async function send(label, txPromise) {
  const tx = await txPromise;
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error(`${label} failed: ${tx.hash}`);
  console.log(`${label}: tx=${receipt.hash} block=${receipt.blockNumber} gasUsed=${receipt.gasUsed}`);
  return receipt;
}

async function rpc(provider, method, params) {
  return provider.send(method, params);
}

async function main() {
  const provider = new JsonRpcProvider(FORK_RPC, FORK_CHAIN_ID, { staticNetwork: true, cacheTimeout: -1 });
  const chainId = Number((await provider.getNetwork()).chainId);
  if (chainId !== FORK_CHAIN_ID) throw new Error(`Expected fork chain ${FORK_CHAIN_ID}, got ${chainId}`);
  // Hardhat has no hardfork history for Base Sepolia, so reads in the forked block
  // fail until one local block exists. Mine one block first; later reads run on the
  // local chain state. (Same fix as Hardhat issue #5511.)
  await rpc(provider, "evm_mine", []);
  const block = await provider.getBlockNumber();
  console.log(`Fork RPC: ${FORK_RPC} chainId=${chainId} block=${block}`);

  // The fork must contain the real Kinder deployment and the real Aave contracts.
  for (const [name, address] of Object.entries({
    liquidator: deployment.liquidator,
    aaveAdapter: deployment.aaveAdapter,
    uniswapAdapter: deployment.uniswapAdapter,
    pool: POOL,
  })) {
    const code = await provider.getCode(address);
    if (!code || code === "0x") throw new Error(`${name} has no code on the fork at ${address}`);
  }

  const wallets = POSITIONS.map((p) => new Wallet(p.walletKey, provider));
  const addresses = wallets.map((w) => getAddress(w.address));
  console.log(`Large-loan borrower (Hardhat #1, fork only): ${addresses[0]}`);
  console.log(`Small-loan borrower (Hardhat #2, fork only): ${addresses[1]}`);

  const dataProvider = new Contract(DATA_PROVIDER, DATA_PROVIDER_ABI, provider);
  const oracle = new Contract(AAVE_ORACLE, ORACLE_ABI, provider);
  const pool = new Contract(POOL, POOL_ABI, provider);

  // 1. Make sure both borrowers hold their WBTC on the fork. Hardhat #1 already has
  //    1 WBTC on the Base Sepolia fork; move some to #2 if needed.
  const wbtcAsB1 = new Contract(WBTC, ERC20_ABI, wallets[0]);
  const b2Balance = BigInt(await wbtcAsB1.balanceOf(addresses[1]));
  const needForB2 = POSITIONS[1].collateralAmount > b2Balance ? POSITIONS[1].collateralAmount - b2Balance : 0n;
  const totalNeeded = POSITIONS[0].collateralAmount + needForB2;
  const b1Balance = BigInt(await wbtcAsB1.balanceOf(addresses[0]));
  if (b1Balance < totalNeeded) {
    const faucetAsB1 = new Contract(FAUCET, FAUCET_ABI, wallets[0]);
    await send("faucet mint WBTC to borrower 1", faucetAsB1.mint(WBTC, addresses[0], totalNeeded - b1Balance));
  }
  if (needForB2 > 0n) {
    await send("transfer WBTC to borrower 2", wbtcAsB1.transfer(addresses[1], needForB2));
  }

  // 2. Impersonate the Aave pool admin on the fork for the two admin actions below
  //    (supply cap raise and oracle source swap). Fork only; not possible on testnet.
  await rpc(provider, "hardhat_impersonateAccount", [ACL_ADMIN]);
  await rpc(provider, "hardhat_setBalance", [ACL_ADMIN, "0x56BC75E2D63100000"]); // 100 ETH on the fork
  // `provider.getSigner(address)` only accepts node-managed accounts; an impersonated
  // address needs a JsonRpcSigner built directly (it sends eth_sendTransaction).
  const admin = new JsonRpcSigner(provider, ACL_ADMIN);

  const providerAddress = await pool.ADDRESSES_PROVIDER();
  const configuratorAddress = await new Contract(
    providerAddress,
    ["function getPoolConfigurator() view returns (address)"],
    provider,
  ).getPoolConfigurator();
  const wbtcATokenAddress = (await dataProvider.getReserveTokensAddresses(WBTC))[0];
  const wbtcATokenSupply = BigInt(await new Contract(wbtcATokenAddress, AToken_ABI, provider).totalSupply());
  console.log(`WBTC aToken supply on the fork: ${wbtcATokenSupply} units (supply cap on testnet: 175 WBTC)`);
  const configurator = new Contract(
    configuratorAddress,
    ["function setSupplyCap(address asset, uint256 newSupplyCap)"],
    admin,
  );
  const setSupplyCapReceipt = await send(
    "PoolConfigurator.setSupplyCap(WBTC, 200) as pool admin (fork only)",
    configurator.setSupplyCap(WBTC, 200),
  );

  // 3. Each borrower supplies WBTC collateral and borrows USDC to the LTV limit.
  const positionsBefore = [];
  for (let i = 0; i < POSITIONS.length; i++) {
    const spec = POSITIONS[i];
    const wallet = wallets[i];
    const address = addresses[i];
    const wbtc = new Contract(WBTC, ERC20_ABI, wallet);
    const usdc = new Contract(USDC, ERC20_ABI, wallet);
    const poolAsUser = new Contract(POOL, POOL_ABI, wallet);

    const usdcBefore = BigInt(await usdc.balanceOf(address));
    const wbtcBefore = BigInt(await wbtc.balanceOf(address));
    console.log(`${spec.kind} borrower before: ${usdcBefore} USDC-units, ${wbtcBefore} WBTC-units`);

    if ((await wbtc.allowance(address, POOL)) < spec.collateralAmount) {
      await send(`approve WBTC (${spec.kind})`, wbtc.approve(POOL, spec.collateralAmount));
    }
    const wbtcReserve = await dataProvider.getUserReserveData(WBTC, address);
    if (BigInt(wbtcReserve[0]) < spec.collateralAmount) {
      await send(`Aave supply ${spec.collateralAmount} WBTC-units (${spec.kind})`, poolAsUser.supply(WBTC, spec.collateralAmount, address, 0));
    }
    if (!(await dataProvider.getUserReserveData(WBTC, address))[8]) {
      await send(`use WBTC as collateral (${spec.kind})`, poolAsUser.setUserUseReserveAsCollateral(WBTC, true));
    }

    const accountBeforeBorrow = await pool.getUserAccountData(address);
    const usdcPrice = BigInt(await oracle.getAssetPrice(USDC));
    const maxBorrowRaw = (BigInt(accountBeforeBorrow[2]) * 10n ** 6n) / usdcPrice;
    const borrowAmount = (maxBorrowRaw * 995n) / 1000n; // 0.5% below the LTV limit
    const usdcDebt = BigInt((await dataProvider.getUserReserveData(USDC, address))[2]);
    if (usdcDebt === 0n) {
      await send(
        `Aave borrow USDC to the limit (${spec.kind})`,
        poolAsUser.borrow(USDC, borrowAmount, 2, 0, address),
      );
    }
    const accountHealthy = await pool.getUserAccountData(address);
    console.log(
      `${spec.kind} position before price drop: collateral=${accountHealthy[0]} debt=${accountHealthy[1]} healthFactor=${accountHealthy[5]}`,
    );
    if (BigInt(accountHealthy[5]) < 10n ** 18n) {
      throw new Error(`${spec.kind} position is already unhealthy before the price drop`);
    }
    positionsBefore.push({
      spec,
      address,
      wallet,
      usdc,
      // Record wallet balances after supply and borrow: this is the state just
      // before the price drop and the bot liquidation.
      usdcBefore: BigInt(await usdc.balanceOf(address)),
      wbtcBefore: BigInt(await wbtc.balanceOf(address)),
      accountHealthy,
    });
  }

  // 4. Lower the WBTC oracle price on the fork only.
  const wbtcPriceBefore = BigInt(await oracle.getAssetPrice(WBTC));
  const aggregatorAddress = await oracle.getSourceOfAsset(WBTC);
  const aggregator = new Contract(
    aggregatorAddress,
    ["function latestAnswer() view returns (int256)", "function decimals() view returns (uint8)"],
    provider,
  );
  const originalPrice = BigInt(await aggregator.latestAnswer());
  console.log(`WBTC oracle before: ${originalPrice} (Aave price ${wbtcPriceBefore})`);
  if (originalPrice !== wbtcPriceBefore) {
    console.log("Note: Aave price differs from feed answer; using the Aave price as the basis.");
  }

  const artifact = JSON.parse(
    fs.readFileSync(path.join(ROOT, "contracts", "artifacts", "contracts", "mocks", "MockAggregator.sol", "MockAggregator.json"), "utf8"),
  );
  const factory = new ContractFactory(artifact.abi, artifact.bytecode, wallets[0]);
  const mockOracle = await factory.deploy(wbtcPriceBefore - (wbtcPriceBefore * BigInt(PRICE_DROP_BPS)) / 10_000n);
  await mockOracle.waitForDeployment();
  const mockOracleAddress = await mockOracle.getAddress();
  console.log(`MockAggregator deployed on the fork: ${mockOracleAddress} price=${await mockOracle.latestAnswer()}`);

  // Swap the WBTC oracle source as the impersonated Aave pool admin (fork only).
  const oracleAsAdmin = oracle.connect(admin);
  const setAssetSourcesReceipt = await send(
    "AaveOracle.setAssetSources([WBTC], MockAggregator) as pool admin (fork only)",
    oracleAsAdmin.setAssetSources([WBTC], [mockOracleAddress]),
  );
  await rpc(provider, "hardhat_stopImpersonatingAccount", [ACL_ADMIN]);

  const priceAfter = BigInt(await oracle.getAssetPrice(WBTC));
  console.log(`WBTC Aave price after: ${priceAfter} (${((Number(priceAfter) / Number(wbtcPriceBefore) - 1) * 100).toFixed(2)}%)`);

  // 5. Register each position through the public registry API with signed consent.
  const positionsOut = [];
  for (const item of positionsBefore) {
    const { spec, address, wallet, usdc, usdcBefore, wbtcBefore } = item;
    const accountAfter = await pool.getUserAccountData(address);
    console.log(
      `${spec.kind} position after price drop: collateral=${accountAfter[0]} debt=${accountAfter[1]} healthFactor=${accountAfter[5]}`,
    );
    if (BigInt(accountAfter[5]) >= 10n ** 18n) {
      throw new Error(`${spec.kind} position is not liquidatable after the price drop`);
    }

    const text = consentMessage(ownerConfig.projectName, {
      wallet: address,
      chainId: FORK_CHAIN_ID,
      chainName: forkChain.name,
      protocol: "aave-v3",
      market: POOL,
      collateralAsset: WBTC,
      debtAsset: USDC,
      marketId: "",
      refundShareBps: ownerConfig.refundShareBps,
    });
    const signature = await wallet.signMessage(text);
    const res = await fetch(`${SITE}/api/registry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        wallet: address,
        chainId: FORK_CHAIN_ID,
        protocol: "aave-v3",
        market: POOL,
        collateralAsset: WBTC,
        debtAsset: USDC,
        signature,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Registry refused the ${spec.kind} entry (${res.status}): ${JSON.stringify(body)}`);
    console.log(`Registered ${spec.kind} fork position: id=${body.entry.id} wallet=${address}`);

    positionsOut.push({
      kind: spec.kind,
      label: spec.label,
      borrower: address,
      registryEntryId: body.entry.id,
      collateralAmount: spec.collateralAmount.toString(),
      healthFactorBeforeDrop: item.accountHealthy[5].toString(),
      healthFactorAfterDrop: accountAfter[5].toString(),
      usdcDebtBefore: (await dataProvider.getUserReserveData(USDC, address))[2].toString(),
      wbtcCollateral: (await dataProvider.getUserReserveData(WBTC, address))[0].toString(),
      borrowerUsdcBefore: usdcBefore.toString(),
      borrowerWbtcBefore: wbtcBefore.toString(),
    });
  }

  const before = {
    recordedAt: new Date().toISOString(),
    forkChainId: FORK_CHAIN_ID,
    forkRpc: FORK_RPC,
    forkBlock: block,
    note: "Local fork of Base Sepolia. Not a public testnet transaction. On the fork only, the Aave pool admin raised the WBTC supply cap (175 to 200 WBTC, the testnet cap was full) and lowered the WBTC oracle price through AaveOracle.setAssetSources with a MockAggregator.",
    liquidator: deployment.liquidator,
    owner: deployment.owner,
    pool: POOL,
    collateralAsset: WBTC,
    debtAsset: USDC,
    wbtcPriceBefore: wbtcPriceBefore.toString(),
    wbtcPriceAfter: priceAfter.toString(),
    mockAggregator: mockOracleAddress,
    adminTxs: {
      setSupplyCap: setSupplyCapReceipt.hash,
      setAssetSources: setAssetSourcesReceipt.hash,
    },
    ownerUsdcBefore: (await new Contract(USDC, ERC20_ABI, provider).balanceOf(deployment.owner)).toString(),
    liquidatorUsdcBefore: (await new Contract(USDC, ERC20_ABI, provider).balanceOf(deployment.liquidator)).toString(),
    positions: positionsOut,
  };
  fs.writeFileSync(path.join(ROOT, "data", "fork-proof-before.json"), JSON.stringify(before, null, 2) + "\n");
  console.log("Wrote data/fork-proof-before.json. Now run the bot to liquidate, then `npm run fork:verify`.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
