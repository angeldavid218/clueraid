import { address, createSolanaRpc } from "@solana/kit";
import { decodeBase64 } from "@/lib/solana/bytes";
import { getSolanaConfig } from "@/lib/solana/config";
import {
  decodeOptionBChallengeAccount,
  type DecodedPublicChallengeAccount,
} from "@/lib/solana/decode-challenge";
import { decodePublicSessionAccount } from "@/lib/solana/decode-session";
import {
  decodeMintDecimals,
  decodeTokenAccountAmount,
} from "@/lib/solana/tokens";
import {
  CLOCK_SYSVAR_ID,
  DELEGATION_PROGRAM_ID,
} from "@/lib/solana/program";

export type FetchedAccount = {
  address: string;
  owner: string;
  data: Uint8Array;
  lamports: bigint;
};

function rpc() {
  return createSolanaRpc(getSolanaConfig().rpcUrl);
}

function isRateLimited(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("429") ||
    message.toLowerCase().includes("too many requests") ||
    message.includes("8100002")
  );
}

export async function fetchAccount(
  accountAddress: string,
): Promise<FetchedAccount | null> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const info = await rpc()
        .getAccountInfo(address(accountAddress), { encoding: "base64" })
        .send();
      if (!info.value) {
        return null;
      }
      return {
        address: accountAddress,
        owner: info.value.owner,
        data: decodeBase64(info.value.data[0]),
        lamports: info.value.lamports,
      };
    } catch (error) {
      lastError = error;
      if (!isRateLimited(error) || attempt === 3) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
    }
  }
  throw lastError;
}

export async function fetchDecodedChallenge(
  challengeAddress: string,
): Promise<DecodedPublicChallengeAccount | null> {
  const config = getSolanaConfig();
  const account = await fetchAccount(challengeAddress);
  if (!account || !config.programId || account.owner !== config.programId) {
    return null;
  }
  return decodeOptionBChallengeAccount(account.data);
}

export async function fetchMintDecimals(mint: string): Promise<number> {
  const account = await fetchAccount(mint);
  if (!account) {
    throw new Error("The prize mint account was not found on Devnet.");
  }
  return decodeMintDecimals(account.data);
}

export async function fetchTokenAmount(
  tokenAccount: string,
): Promise<bigint | null> {
  const account = await fetchAccount(tokenAccount);
  if (!account) {
    return null;
  }
  return decodeTokenAccountAmount(account.data);
}

export async function fetchClockUnix(): Promise<bigint> {
  const account = await fetchAccount(CLOCK_SYSVAR_ID);
  if (!account || account.data.length < 40) {
    throw new Error("Clock sysvar is unavailable.");
  }
  let value = BigInt(0);
  for (let index = 0; index < 8; index += 1) {
    value |= BigInt(account.data[32 + index] ?? 0) << BigInt(8 * index);
  }
  return BigInt.asIntN(64, value);
}

export type SessionObservation = {
  address: string;
  exists: boolean;
  owner: string | null;
  delegated: boolean;
  returnedToProgram: boolean;
  decoded: ReturnType<typeof decodePublicSessionAccount> | null;
};

export async function observeSession(
  sessionAddress: string,
): Promise<SessionObservation> {
  const config = getSolanaConfig();
  const account = await fetchAccount(sessionAddress);
  if (!account) {
    return {
      address: sessionAddress,
      exists: false,
      owner: null,
      delegated: false,
      returnedToProgram: false,
      decoded: null,
    };
  }
  const returnedToProgram = account.owner === config.programId;
  let decoded = null;
  if (returnedToProgram) {
    try {
      decoded = decodePublicSessionAccount(account.data);
    } catch {
      decoded = null;
    }
  }
  return {
    address: sessionAddress,
    exists: true,
    owner: account.owner,
    delegated: account.owner === DELEGATION_PROGRAM_ID,
    returnedToProgram,
    decoded,
  };
}

export async function waitForReturnedSession(
  sessionAddress: string,
  attempts = 45,
): Promise<SessionObservation> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const observation = await observeSession(sessionAddress);
    if (
      observation.returnedToProgram &&
      observation.decoded?.status === "settled" &&
      observation.decoded.answerWiped
    ) {
      return observation;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(
    "The session has not returned to the game program with a wiped settled image.",
  );
}
