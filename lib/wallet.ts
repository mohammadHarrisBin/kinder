"use client";

import { BrowserProvider, getAddress } from "ethers";
import type { ChainInfo } from "./types";

export type Eip1193Provider = {
  request: (args: { method: string; params?: unknown[] | object }) => Promise<unknown>;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, handler: (...args: unknown[]) => void) => void;
  isMetaMask?: boolean;
};

export function getInjected(): Eip1193Provider | null {
  if (typeof window === "undefined") return null;
  const eth = (window as unknown as { ethereum?: Eip1193Provider }).ethereum;
  return eth && typeof eth.request === "function" ? eth : null;
}

export async function connectWallet(eth: Eip1193Provider): Promise<{ account: string; chainId: number }> {
  const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
  if (!accounts || accounts.length === 0) throw new Error("No wallet account was shared");
  const chainHex = (await eth.request({ method: "eth_chainId" })) as string;
  return { account: getAddress(accounts[0]), chainId: Number.parseInt(chainHex, 16) };
}

export async function readWalletState(
  eth: Eip1193Provider,
): Promise<{ account: string | null; chainId: number }> {
  const accounts = (await eth.request({ method: "eth_accounts" })) as string[];
  const chainHex = (await eth.request({ method: "eth_chainId" })) as string;
  return {
    account: accounts && accounts.length > 0 ? getAddress(accounts[0]) : null,
    chainId: Number.parseInt(chainHex, 16),
  };
}

export async function signWithWallet(eth: Eip1193Provider, account: string, text: string): Promise<string> {
  const provider = new BrowserProvider(eth);
  const signer = await provider.getSigner(account);
  return signer.signMessage(text);
}

/** Ask the wallet to switch networks. Adds the local chain if the wallet does not know it. */
export async function switchNetwork(eth: Eip1193Provider, chain: ChainInfo): Promise<void> {
  const chainIdHex = `0x${chain.chainId.toString(16)}`;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainIdHex }] });
    return;
  } catch (err) {
    const code = (err as { code?: number })?.code;
    if (code !== 4902) throw err;
  }

  if (!chain.rpcUrl) {
    throw new Error(`Add ${chain.name} in your wallet first, then try again.`);
  }
  const rpcUrl = chain.rpcUrl.startsWith("/") ? `${window.location.origin}${chain.rpcUrl}` : chain.rpcUrl;
  await eth.request({
    method: "wallet_addEthereumChain",
    params: [
      {
        chainId: chainIdHex,
        chainName: chain.name,
        rpcUrls: [rpcUrl],
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        blockExplorerUrls: chain.explorerUrl ? [chain.explorerUrl] : [],
      },
    ],
  });
}
