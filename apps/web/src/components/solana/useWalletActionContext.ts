"use client";

import { useWalletSession } from "@/components/solana/useWalletSession";
import type { WalletActionContext } from "@/services/wallet-context";

export function useWalletActionContext(): WalletActionContext | null {
  const { client, signer, address, wrongNetwork, signMessage } =
    useWalletSession();
  if (!signer || !address) {
    return null;
  }
  return {
    client,
    signer,
    walletAddress: address,
    wrongNetwork,
    signMessage: async (message) => signMessage(message),
  };
}
