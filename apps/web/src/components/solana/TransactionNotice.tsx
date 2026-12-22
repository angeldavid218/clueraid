import { explorerTxUrl } from "@/lib/solana/explorer";

export function TransactionNotice({
  status,
  message,
  signature,
  layer = "l1",
}: {
  status: string;
  message: string;
  signature: string | null;
  layer?: "l1" | "tee";
}) {
  return (
    <div className="rounded-xl border border-base-300 bg-base-100 px-3 py-3 text-sm">
      <p className="font-medium">{status}</p>
      <p className="mt-1 text-muted">{message}</p>
      {signature && layer === "l1" ? (
        <p className="mt-2 break-all font-mono text-xs">
          <a
            className="text-primary hover:underline"
            href={explorerTxUrl(signature)}
            target="_blank"
            rel="noreferrer"
          >
            View L1 transaction on Solana Explorer
          </a>
        </p>
      ) : null}
      {signature && layer === "tee" ? (
        <p className="mt-2 text-xs text-muted">
          TEE confirmation recorded. Guess and answer bytes are not shown.
        </p>
      ) : null}
    </div>
  );
}
