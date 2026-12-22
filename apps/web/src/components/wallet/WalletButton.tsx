"use client";

import { Wallet } from "lucide-react";
import { useId, useMemo, useState } from "react";
import {
  useConnect,
  useDisconnect,
  useWallets,
  WalletReadyGate,
} from "@solana/kit-plugin-wallet/react";
import { useClient } from "@solana/react";
import type { AppClient } from "@/components/solana/SolanaProviders";
import { useWalletSession } from "@/components/solana/useWalletSession";
import { shortenAddress } from "@/lib/solana/config";
import { normalizeSolanaError } from "@/lib/solana/errors";

const PREFERRED_WALLETS = ["Phantom", "Solflare"];

function WalletButtonReady() {
  const panelId = useId();
  const client = useClient<AppClient>();
  const wallets = useWallets(client);
  const { dispatch: connect, isRunning: connecting, error: connectError } =
    useConnect(client);
  const { dispatch: disconnect, isRunning: disconnecting } =
    useDisconnect(client);
  const { connected, address, wrongNetwork, status } = useWalletSession();
  const [open, setOpen] = useState(false);

  const orderedWallets = useMemo(() => {
    return [...wallets].sort((left, right) => {
      const leftRank = PREFERRED_WALLETS.indexOf(left.name);
      const rightRank = PREFERRED_WALLETS.indexOf(right.name);
      return (leftRank === -1 ? 99 : leftRank) - (rightRank === -1 ? 99 : rightRank);
    });
  }, [wallets]);

  const connectMessage = connectError
    ? normalizeSolanaError(connectError).message
    : null;

  return (
    <div className="relative">
      <button
        type="button"
        className="btn btn-sm border-base-300 bg-base-200 text-base-content hover:border-primary/40 hover:bg-base-300"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <Wallet className="size-4" aria-hidden="true" />
        {connected && address
          ? shortenAddress(address)
          : status === "connecting" || connecting
            ? "Connecting…"
            : "Connect wallet"}
      </button>
      {open ? (
        <div
          id={panelId}
          className="absolute right-0 z-50 mt-2 w-72 rounded-xl border border-base-300 bg-base-200 p-3 text-sm shadow-[var(--clueraid-shadow-vault)]"
        >
          <p className="font-medium">Solana Devnet wallet</p>
          {connected && address ? (
            <div className="mt-2 space-y-2">
              <p className="font-mono text-xs text-muted">{address}</p>
              {wrongNetwork ? (
                <p className="text-error">
                  This wallet account is not on Solana Devnet. Switch the wallet
                  network before signing.
                </p>
              ) : (
                <p className="text-muted">Connected on Devnet.</p>
              )}
              <button
                type="button"
                className="btn btn-outline btn-sm w-full border-base-300"
                disabled={disconnecting}
                onClick={() => disconnect()}
              >
                Disconnect
              </button>
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              <p className="text-muted">
                Phantom is preferred. Solflare is listed when the browser
                exposes it.
              </p>
              {orderedWallets.length === 0 ? (
                <p className="text-muted">
                  No Devnet-capable wallet was detected. Install Phantom or
                  Solflare.
                </p>
              ) : (
                orderedWallets.map((wallet) => (
                  <button
                    key={wallet.name}
                    type="button"
                    className="btn btn-sm w-full border-base-300 bg-base-100"
                    disabled={connecting}
                    onClick={() => connect(wallet)}
                  >
                    Connect {wallet.name}
                  </button>
                ))
              )}
              {connectMessage ? (
                <p className="text-error">{connectMessage}</p>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function WalletButton() {
  const client = useClient<AppClient>();
  return (
    <WalletReadyGate
      client={client}
      fallback={
        <button
          type="button"
          className="btn btn-sm border-base-300 bg-base-200"
          disabled
        >
          <Wallet className="size-4" aria-hidden="true" />
          Wallet
        </button>
      }
    >
      <WalletButtonReady />
    </WalletReadyGate>
  );
}
