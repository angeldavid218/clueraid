"use client";

import { createClient } from "@solana/kit";
import { solanaRpc } from "@solana/kit-plugin-rpc";
import { walletSigner } from "@solana/kit-plugin-wallet";
import { ClientProvider } from "@solana/react";
import { useState, type ReactNode } from "react";
import { getSolanaConfig } from "@/lib/solana/config";

function createAppClient() {
  const config = getSolanaConfig();
  return createClient()
    .use(
      walletSigner({
        chain: config.chain,
        storageKey: "clueraid-wallet",
      }),
    )
    .use(
      solanaRpc({
        rpcUrl: config.rpcUrl,
        transactionConfig: { version: 0 },
      }),
    );
}

export type AppClient = ReturnType<typeof createAppClient>;

export function SolanaProviders({ children }: { children: ReactNode }) {
  const [client] = useState(createAppClient);
  return <ClientProvider client={client}>{children}</ClientProvider>;
}
