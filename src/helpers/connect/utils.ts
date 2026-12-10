// @ts-ignore
import store from "@/store";
import { providers } from "ethers";
import type { Address } from "viem";
import type { Config } from "@wagmi/core";
// @ts-ignore
import { sanctionAbi } from "@/abis/sanctionAbi";
import { walletConnect } from "@wagmi/connectors";
import { rpcList } from "@/helpers/chains/rpcList";
import { MAINNET_CHAIN_ID } from "@/constants/global";
import { filterRpcUrls } from "@/helpers/chains/utils";
import { fallback, getEnsName, http } from "@wagmi/core";
import { getAccountHelper } from "@/helpers/walletClienHelper";
import notification from "@/helpers/notification/notification";
import { DEFAULT_MAINNET_RPC } from "@/helpers/chains/rpcList";
import { SANCTIONS_LIST_ADDRESS } from "@/constants/tokensAddress";
import { getViemConfigById } from "@/helpers/chains/getChainsInfo";
import { initPublicClient } from "@/helpers/chains/initPublicClient";

export const createConnectTransport = () => {
  return Object.fromEntries(
    Object.entries(rpcList).map(([chainId, urls]) => {
      const filteredUrls = filterRpcUrls(urls);
      return [
        chainId,
        fallback(
          filteredUrls.map((url) => http(url)),
          {
            rank: false,
            retryCount: 0,
            retryDelay: 1000000,
          }
        ),
      ];
    })
  );
};

export const createConnectors = () => {
  return [
    walletConnect({
      projectId: import.meta.env.VITE_APP_CONNECT_KEY,
    }),
  ];
};

const SANCTIONS_API_TIMEOUT_MS = 5000;

async function checkSanctionAddressViaApi(
  address: Address,
  rawApiUrl: string
): Promise<boolean> {
  let base: URL;
  try {
    base = new URL(rawApiUrl.trim());
  } catch {
    throw new Error("VITE_SANCTIONS_API_URL must be a valid https:// URL");
  }
  if (base.protocol !== "https:" || base.username || base.password) {
    throw new Error(
      "VITE_SANCTIONS_API_URL must use an https:// origin without credentials"
    );
  }
  const basePath = base.pathname.replace(/\/+$/, "");
  const endpoint = new URL(base.origin);
  endpoint.pathname = `${basePath}/v1/check/${encodeURIComponent(address)}`;
  endpoint.searchParams.set("only", "sanctions");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SANCTIONS_API_TIMEOUT_MS);
  try {
    const res = await fetch(endpoint.toString(), {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Sanctions API returned HTTP ${res.status}`);
    }
    const payload = (await res.json()) as {
      sanctions?: { complete?: unknown; status?: unknown };
    };
    if (payload?.sanctions?.complete !== true) {
      throw new Error("Sanctions API response was incomplete");
    }
    if (payload.sanctions.status === "SANCTIONED") return true;
    if (
      payload.sanctions.status === "NONE" ||
      payload.sanctions.status === "UNSANCTIONED"
    ) {
      return false;
    }
    throw new Error("Sanctions API returned an unrecognized status");
  } finally {
    clearTimeout(timer);
  }
}

export const checkSanctionAddress = async (address: Address) => {
  const apiUrl = import.meta.env.VITE_SANCTIONS_API_URL?.trim();
  let isSanctioned: boolean;

  if (apiUrl) {
    isSanctioned = await checkSanctionAddressViaApi(address, apiUrl);
  } else {
    // Legacy Chainalysis sanctions oracle stopped updating in March 2026.
    // Set VITE_SANCTIONS_API_URL (keyless CORS HTTPS API) or
    // VITE_SANCTIONS_ORACLE_ADDRESS for post-March 2026 updates.
    const mainnet = getViemConfigById(MAINNET_CHAIN_ID);
    const publicClient = initPublicClient(mainnet);
    const oracleAddress = (import.meta.env.VITE_SANCTIONS_ORACLE_ADDRESS?.trim() ||
      SANCTIONS_LIST_ADDRESS) as Address;

    isSanctioned = (await publicClient.readContract({
      address: oracleAddress,
      abi: sanctionAbi,
      functionName: "isSanctioned",
      args: [address],
    })) as boolean;
  }

  if (!isSanctioned) return isSanctioned;
  else await store.dispatch("notifications/new", notification.sanctionAddress);
};

export const getUserEnsName = async (wagmiConfig: Config, address: Address) => {
  if (!address) return null;

  try {
    return await getEnsName(wagmiConfig, {
      address: address,
      chainId: MAINNET_CHAIN_ID,
    });
  } catch (error) {
    return await new providers.StaticJsonRpcProvider(
      DEFAULT_MAINNET_RPC
    ).lookupAddress(address);
  }
};

export const commitWalletData = async (
  chainId: number,
  provider: providers.StaticJsonRpcProvider,
  address: Address | null,
  ensName: string | null,
  setWalletConnection: boolean,
  wagmiConfig: Config
) => {
  store.commit("setChainId", chainId);
  store.commit("setProvider", provider);
  store.commit("setAccount", address);
  store.commit("setENSName", ensName);
  store.commit("setWalletConnection", setWalletConnection);
  store.commit("setWagmiConfig", wagmiConfig);
};

export const openConnectPopup = () => {
  const account = getAccountHelper();
  if (account.isConnected) return;
  store.commit("setPopupState", { type: "connect", isShow: true });
};
