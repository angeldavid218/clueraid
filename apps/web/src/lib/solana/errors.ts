import { redactSensitiveText } from "@/lib/solana/redact";

export type NormalizedSolanaError = {
  code:
    | "wallet_disconnected"
    | "wallet_rejected"
    | "wrong_network"
    | "insufficient_balance"
    | "blockhash_expired"
    | "program_error"
    | "rpc_error"
    | "unsupported"
    | "unknown";
  message: string;
};

function readMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }
  return "The Solana request failed.";
}

export function normalizeSolanaError(error: unknown): NormalizedSolanaError {
  const message = readMessage(error);
  const lower = message.toLowerCase();

  if (
    lower.includes("user rejected") ||
    lower.includes("rejected the request") ||
    lower.includes("approval denied") ||
    lower.includes("user denied")
  ) {
    return {
      code: "wallet_rejected",
      message: "The wallet rejected the request. No transaction was sent.",
    };
  }

  if (
    lower.includes("not connected") ||
    lower.includes("wallet disconnected") ||
    lower.includes("no wallet")
  ) {
    return {
      code: "wallet_disconnected",
      message: "Connect a Devnet wallet before sending a transaction.",
    };
  }

  if (
    lower.includes("insufficient") ||
    lower.includes("debit an account") ||
    lower.includes("no record of a prior credit")
  ) {
    return {
      code: "insufficient_balance",
      message: "The connected wallet does not have enough Devnet SOL or tokens.",
    };
  }

  if (lower.includes("blockhash") || lower.includes("expired")) {
    return {
      code: "blockhash_expired",
      message: "The transaction expired before confirmation. Try again.",
    };
  }

  if (lower.includes("custom program error") || lower.includes("program failed")) {
    return {
      code: "program_error",
      message: "The program rejected the transaction.",
    };
  }

  if (lower.includes("429") || lower.includes("failed to fetch") || lower.includes("rpc")) {
    return {
      code: "rpc_error",
      message: "The Devnet RPC request failed. Retry in a moment.",
    };
  }

  return {
    code: "unknown",
    message: redactSensitiveText(message),
  };
}
