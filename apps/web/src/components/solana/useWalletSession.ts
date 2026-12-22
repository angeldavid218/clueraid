"use client";

import {
  useConnectedWallet,
  useWalletStatus,
} from "@solana/kit-plugin-wallet/react";
import { useClient } from "@solana/react";
import { getSolanaConfig } from "@/lib/solana/config";
import type { AppClient } from "@/components/solana/SolanaProviders";

export function useWalletSession() {
  const client = useClient<AppClient>();
  const connected = useConnectedWallet(client);
  const status = useWalletStatus(client);
  const expectedChain = getSolanaConfig().chain;
  const accountChains = connected?.account.chains ?? [];
  const wrongNetwork = Boolean(
    connected && !accountChains.includes(expectedChain),
  );

  return {
    client,
    connected,
    status,
    address: connected?.account.address ?? null,
    signer: connected?.signer ?? null,
    wrongNetwork,
    canSign: Boolean(connected?.signer) && !wrongNetwork,
    signMessage: (message: Uint8Array) => client.wallet.signMessage(message),
  };
}
