import { CircleAlert } from "lucide-react";
import type { ChainCatalogStatus } from "@/services/chain-challenge-repository";

export function ChainStatusBanner({
  status,
  error,
}: {
  status: ChainCatalogStatus;
  error: string | null;
}) {
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-xl border border-primary/25 bg-primary/10 px-3 py-2.5 text-sm text-primary"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div>
        <p>{error ?? status.message}</p>
        <p className="mt-1 text-xs text-muted">
          Cluster: Devnet
          {status.genesisHash ? ` · genesis ${status.genesisHash.slice(0, 8)}…` : ""}
          {status.programId ? ` · program ${status.programId}` : " · no program ID"}
        </p>
      </div>
    </div>
  );
}
