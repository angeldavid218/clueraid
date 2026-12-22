import type { Instruction } from "@solana/kit";
import { getSolanaConfig } from "@/lib/solana/config";
import { normalizeSolanaError } from "@/lib/solana/errors";

export type TransactionSendClient = {
  sendTransaction: (
    instructions: readonly Instruction[],
  ) => Promise<{ context: { signature: string } }>;
  wallet: {
    getState: () => {
      connected: { account: { address: string; chains: readonly string[] } } | null;
    };
  };
};

export type TransactionSubmitResult = {
  status: "confirmed" | "rejected" | "failed" | "blocked";
  signature: string | null;
  message: string;
};

export async function submitWalletTransaction(input: {
  client: TransactionSendClient;
  instructions: readonly Instruction[];
  wrongNetwork: boolean;
}): Promise<TransactionSubmitResult> {
  const connected = input.client.wallet.getState().connected;
  if (!connected) {
    return {
      status: "failed",
      signature: null,
      message: "Connect a Devnet wallet before sending a transaction.",
    };
  }
  if (input.wrongNetwork) {
    return {
      status: "failed",
      signature: null,
      message: "The connected wallet is not on Solana Devnet.",
    };
  }
  if (input.instructions.length === 0) {
    return {
      status: "blocked",
      signature: null,
      message: "No verified program instruction was prepared.",
    };
  }

  try {
    const result = await input.client.sendTransaction(input.instructions);
    return {
      status: "confirmed",
      signature: result.context.signature,
      message: `Transaction confirmed on ${getSolanaConfig().cluster}.`,
    };
  } catch (error) {
    const normalized = normalizeSolanaError(error);
    return {
      status: normalized.code === "wallet_rejected" ? "rejected" : "failed",
      signature: null,
      message: normalized.message,
    };
  }
}
