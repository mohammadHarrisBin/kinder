export type Protocol = "aave-v3" | "morpho";

export interface ChainInfo {
  chainId: number;
  name: string;
  shortName: string;
  local: boolean;
  testnet: boolean;
  fork?: boolean;
  explorerUrl: string;
  rpcUrl: string | null;
  aaveV3Pool: string;
}

export interface NetworkSettings {
  name: string;
  aaveV3Pool: string;
  aaveDataProvider: string;
  aaveOracle: string;
  uniswapV3Router: string;
  uniswapV3Quoter: string;
  swapFeeTier: number;
  maxSlippageBps: number;
  closeFactorBps: number;
  flashLoanFeeBps: number;
  useATokenPath: boolean;
  morpho?: string;
  morphoIrm?: string;
  morphoMarket?: {
    loanToken: string;
    collateralToken: string;
    oracle: string;
    lltv: string;
    closeFactorBps?: number;
  };
}

export interface DeploymentInfo {
  chainId: number;
  liquidator: string;
  market: string;
  router?: string;
  aaveAdapter?: string;
  uniswapAdapter?: string;
  morpho?: string;
  morphoAdapter?: string;
  morphoMarket?: {
    loanToken: string;
    collateralToken: string;
    oracle: string;
    irm: string;
    lltv: string;
  };
  morphoMarketId?: string;
  collateralToken?: string;
  debtToken?: string;
  collateralSymbol?: string;
  debtSymbol?: string;
}

export interface PublicConfig {
  projectName: string;
  refundShareBps: number;
  maxRefundShareBps: number;
  mock: {
    liquidationBonusBps: number;
    closeFactorBps: number;
    swapFeeBps: number;
    flashLoanFeeBps: number;
    collateralPriceUsd: string;
    debtPriceUsd: string;
  };
  chains: ChainInfo[];
  deployments: Record<string, DeploymentInfo>;
  networks: Record<string, NetworkSettings>;
}

export interface RegistryEntry {
  id: string;
  wallet: string;
  chainId: number;
  protocol: Protocol;
  market: string;
  collateralAsset: string;
  debtAsset: string;
  marketId: string;
  consentVersion: string;
  consentText: string;
  signature: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RegistryEntryView extends RegistryEntry {
  chainName: string;
  protocolLabel: string;
  healthFactor: string | null;
  healthNote: string | null;
  estimatedRefund: string | null;
  estimatedRefundSymbol: string | null;
}

export interface Receipt {
  txHash: string;
  logIndex: number;
  chainId: number;
  blockNumber: number;
  borrower: string;
  keeper: string;
  protocol: string;
  market: string;
  debtAsset: string;
  debtSymbol: string;
  debtDecimals: number;
  collateralAsset: string;
  collateralSymbol: string;
  debtRepaid: string;
  collateralSeized: string;
  profit: string;
  refund: string;
  ownerFee: string;
  explorerUrl: string | null;
  createdAt: string;
}

export interface Stats {
  walletsProtected: number;
  receiptCount: number;
  totalRefunded: { symbol: string; decimals: number; amount: string }[];
}

export interface BotStatus {
  updatedAt: string;
  bot: {
    alive: boolean;
    status: string;
    detail: string;
    lastSeenAt: string | null;
    ageSeconds: number | null;
    dryRun: boolean;
  };
  positionsWatched: number;
  liquidationsDone: number;
  chainsWatched: string[];
}
