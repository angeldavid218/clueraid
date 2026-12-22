"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { TransactionNotice } from "@/components/solana/TransactionNotice";
import { useWalletActionContext } from "@/components/solana/useWalletActionContext";
import { useWalletSession } from "@/components/solana/useWalletSession";
import type { ChallengeDetail } from "@/lib/types/challenge";
import {
  settlementPort,
  type SettlementAction,
  type SettlementResult,
} from "@/services/settlement-port";

const ACTION_LABELS: Record<SettlementAction, string> = {
  sanitize_undelegate: "Sanitize and undelegate",
  finalize: "Finalize",
  claim: "Claim",
  refund: "Refund",
};

export function SettlementPanel({ challenge }: { challenge: ChallengeDetail }) {
  const { address, wrongNetwork } = useWalletSession();
  const wallet = useWalletActionContext();
  const router = useRouter();
  const [pending, setPending] = useState<SettlementAction | null>(null);
  const [result, setResult] = useState<SettlementResult | null>(null);
  const [lastAction, setLastAction] = useState<SettlementAction | null>(null);
  const views = useMemo(
    () =>
      settlementPort.getActionViews({
        challenge,
        walletAddress: address,
        wrongNetwork,
      }),
    [address, challenge, wrongNetwork],
  );

  return (
    <section className="rounded-2xl border border-base-300 bg-base-200 p-5">
      <h2 className="font-display text-xl">Settlement</h2>
      <p className="mt-2 text-sm leading-6 text-muted">
        Eligibility shown here is a hint. The program is the authority. A
        confirmed claim means L1 paid the recorded winner. It does not prove TEE
        execution.
      </p>
      <div className="mt-3 space-y-2">
        {views.map((view) => (
          <button
            key={view.action}
            type="button"
            className="btn w-full"
            disabled={!view.enabled || pending !== null}
            onClick={() => {
              setPending(view.action);
              setLastAction(view.action);
              void settlementPort
                .submit({
                  action: view.action,
                  challenge,
                  wallet,
                })
                .then((next) => {
                  setResult(next);
                  router.refresh();
                })
                .finally(() => setPending(null));
            }}
          >
            {pending === view.action
              ? "Waiting for confirmation…"
              : ACTION_LABELS[view.action]}
          </button>
        ))}
      </div>
      <ul className="mt-3 space-y-1 text-xs leading-5 text-muted">
        {views.map((view) => (
          <li key={`${view.action}-reason`}>{view.reason}</li>
        ))}
      </ul>
      {result ? (
        <div className="mt-3">
          <TransactionNotice
            status={result.status}
            message={result.message}
            signature={result.signature}
            layer={lastAction === "sanitize_undelegate" ? "tee" : "l1"}
          />
        </div>
      ) : null}
    </section>
  );
}
