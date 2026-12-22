"use client";

import { useEffect, useState } from "react";
import { useWalletSession } from "@/components/solana/useWalletSession";
import { DEVNET_GENESIS_HASH, getSolanaConfig } from "@/lib/solana/config";

export function NetworkBanner() {
  const { wrongNetwork, connected } = useWalletSession();
  const [rpcMismatch, setRpcMismatch] = useState<string | null>(null);

  useEffect(() => {
    const { rpcUrl } = getSolanaConfig();
    let cancelled = false;

    async function probe() {
      try {
        const response = await fetch(rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getGenesisHash",
          }),
        });
        const payload = (await response.json()) as { result?: string };
        if (!cancelled && payload.result && payload.result !== DEVNET_GENESIS_HASH) {
          setRpcMismatch(
            "The configured RPC is not Solana Devnet. Wallet signing is blocked until the cluster is corrected.",
          );
        }
      } catch {
        if (!cancelled) {
          setRpcMismatch("Devnet RPC could not be reached from this browser.");
        }
      }
    }

    void probe();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!wrongNetwork && !rpcMismatch) {
    return null;
  }

  return (
    <div
      role="alert"
      className="border-b border-error/30 bg-error/10 px-4 py-2 text-center text-sm text-error"
    >
      {wrongNetwork && connected
        ? "Wrong network: connect a wallet account on Solana Devnet."
        : rpcMismatch}
    </div>
  );
}
