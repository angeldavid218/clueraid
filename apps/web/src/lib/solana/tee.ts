"use client";

import {
  address,
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { Buffer } from "buffer";
import { getSolanaConfig } from "@/lib/solana/config";
import { permissionReadAllowsSeal } from "@/lib/solana/permission";
import { derivePermissionAddress } from "@/lib/solana/pda";
import { redactSensitiveText } from "@/lib/solana/redact";
import { MAGICBLOCK_TEE_RPC } from "@/lib/solana/program";

type TeeAuth = {
  token: string;
  expiresAt: number;
  rpcUrl: string;
};

const authCache = new Map<string, TeeAuth>();

function ensureBuffer(): void {
  const globalBuffer = globalThis as typeof globalThis & {
    Buffer?: typeof Buffer;
  };
  if (!globalBuffer.Buffer) {
    globalBuffer.Buffer = Buffer;
  }
}

function teeBaseUrl(): string {
  return getSolanaConfig().teeRpcUrl || MAGICBLOCK_TEE_RPC;
}

async function loadMagicblock() {
  ensureBuffer();
  return import("@magicblock-labs/ephemeral-rollups-sdk");
}

export async function verifyConfiguredTeeIntegrity(): Promise<void> {
  const sdk = await loadMagicblock();
  try {
    await sdk.verifyTeeRpcIntegrity(teeBaseUrl());
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "TEE integrity verification failed.";
    throw new Error(
      `MagicBlock TEE integrity verification failed. Guess and seal transactions were not sent. ${redactSensitiveText(message)}`,
    );
  }
}

export async function authorizeTeeWallet(input: {
  walletAddress: string;
  signMessage: (message: Uint8Array) => Promise<Uint8Array>;
}): Promise<TeeAuth> {
  const cached = authCache.get(input.walletAddress);
  if (cached && cached.expiresAt > Date.now() + 30_000) {
    return cached;
  }
  const sdk = await loadMagicblock();
  const { PublicKey } = await import("@solana/web3.js");
  const { token, expiresAt } = await sdk.getAuthToken(
    teeBaseUrl(),
    new PublicKey(input.walletAddress),
    async (message) => input.signMessage(message),
  );
  const auth = {
    token,
    expiresAt,
    rpcUrl: `${teeBaseUrl()}?token=${encodeURIComponent(token)}`,
  };
  authCache.set(input.walletAddress, auth);
  return auth;
}

async function teeRpc(rpcUrl: string, method: string, params: unknown[]) {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const payload = (await response.json()) as {
    result?: unknown;
    error?: { message?: string };
  };
  if (!response.ok || payload.error) {
    throw new Error(
      redactSensitiveText(
        payload.error?.message ?? `TEE RPC ${method} failed.`,
      ),
    );
  }
  return payload.result;
}

export async function fetchTeeAccount(
  rpcUrl: string,
  accountAddress: string,
): Promise<{ owner: string; data: Uint8Array } | null> {
  const result = (await teeRpc(rpcUrl, "getAccountInfo", [
    accountAddress,
    { encoding: "base64", commitment: "confirmed" },
  ])) as {
    value: { owner: string; data: [string, string] } | null;
  };
  if (!result?.value) {
    return null;
  }
  const binary = atob(result.value.data[0]);
  const data = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    data[index] = binary.charCodeAt(index);
  }
  return { owner: result.value.owner, data };
}

export async function confirmPrivatePermission(input: {
  rpcUrl: string;
  session: string;
}): Promise<void> {
  const permission = await derivePermissionAddress(input.session);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const account = await fetchTeeAccount(input.rpcUrl, permission);
    if (
      permissionReadAllowsSeal({
        owner: account?.owner ?? null,
        data: account?.data ?? null,
        session: input.session,
      })
    ) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(
    "Private permission state with an empty member list was not confirmed. The answer was not sealed.",
  );
}

export async function sendTeeTransaction(input: {
  rpcUrl: string;
  signer: TransactionSigner;
  instructions: readonly Instruction[];
}): Promise<{ signature: string }> {
  if (input.rpcUrl.includes("api.devnet.solana.com")) {
    throw new Error("TEE instructions cannot be sent to the public Devnet RPC.");
  }
  const rpc = createSolanaRpc(input.rpcUrl);
  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();
  const message = appendTransactionMessageInstructions(
    input.instructions,
    setTransactionMessageLifetimeUsingBlockhash(
      latestBlockhash,
      setTransactionMessageFeePayer(
        address(input.signer.address),
        createTransactionMessage({ version: "legacy" }),
      ),
    ),
  );
  try {
    const signed = await signTransactionMessageWithSigners(message);
    const signature = getSignatureFromTransaction(signed);
    const wire = getBase64EncodedWireTransaction(signed);
    await rpc
      .sendTransaction(wire, {
        encoding: "base64",
        skipPreflight: false,
        preflightCommitment: "confirmed",
      })
      .send();

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const statuses = await rpc
        .getSignatureStatuses([signature], { searchTransactionHistory: true })
        .send();
      const status = statuses.value[0];
      if (status?.err) {
        throw new Error("The TEE transaction failed after submission.");
      }
      if (
        status?.confirmationStatus === "confirmed" ||
        status?.confirmationStatus === "finalized"
      ) {
        return { signature };
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(
      "The TEE transaction was submitted, but confirmation was not observed.",
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "The TEE transaction failed.";
    throw new Error(redactSensitiveText(message));
  }
}
