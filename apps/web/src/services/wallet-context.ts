import type { Instruction, TransactionSigner } from "@solana/kit";
import type { AppClient } from "@/components/solana/SolanaProviders";

export type WalletActionContext = {
  client: AppClient;
  signer: TransactionSigner;
  walletAddress: string;
  wrongNetwork: boolean;
  signMessage: (message: Uint8Array) => Promise<Uint8Array>;
};

export type ConfirmedTransaction = {
  signature: string;
};

export async function sendL1Instructions(
  client: AppClient,
  instructions: readonly Instruction[],
): Promise<ConfirmedTransaction> {
  const result = await client.sendTransaction(instructions);
  return { signature: result.context.signature };
}
