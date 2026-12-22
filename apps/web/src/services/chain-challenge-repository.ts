import { address, createSolanaRpc } from "@solana/kit";
import { toChallengeSummary } from "@/lib/read-model/public-challenge";
import { fetchAccount, fetchMintDecimals } from "@/lib/solana/accounts";
import { decodeBase64 } from "@/lib/solana/bytes";
import { getSolanaConfig } from "@/lib/solana/config";
import { decodeOptionBChallengeAccount } from "@/lib/solana/decode-challenge";
import { mapDecodedChallengeToDetail } from "@/lib/solana/map-challenge";
import {
  deriveChallengeAddress,
  deriveChallengeAddresses,
} from "@/lib/solana/pda";
import { probeConfiguredProgram, probeDevnetCluster } from "@/lib/solana/rpc";
import type { Challenge, ChallengeDetail } from "@/lib/types/challenge";
import type {
  ChallengeIdentity,
  ChallengeReadRepository,
} from "@/services/challenge-read-repository";

export type ChainCatalogStatus = {
  clusterOk: boolean;
  clusterError: string | null;
  genesisHash: string | null;
  programId: string | null;
  programExists: boolean;
  programAccountCount: number | null;
  readsEnabled: boolean;
  message: string;
};

async function loadDecodedChallenges(): Promise<ChallengeDetail[]> {
  const config = getSolanaConfig();
  const cluster = await probeDevnetCluster();
  if (!cluster.ok) {
    throw new Error(cluster.error ?? "Devnet cluster probe failed.");
  }
  if (!config.readsEnabled || !config.programId) {
    return [];
  }

  const program = await probeConfiguredProgram();
  if (!program.exists || !program.executable) {
    throw new Error(program.error ?? "Configured program is not readable.");
  }

  const rpc = createSolanaRpc(config.rpcUrl);
  const accounts = await rpc
    .getProgramAccounts(address(config.programId), {
      encoding: "base64",
    })
    .send();

  const nowMs = Date.now();
  const details: ChallengeDetail[] = [];
  const decimalsCache = new Map<string, number>();
  for (const entry of accounts) {
    if (entry.account.owner !== config.programId) {
      continue;
    }
    const encoded = entry.account.data[0];
    try {
      const decoded = decodeOptionBChallengeAccount(decodeBase64(encoded));
      const derived = await deriveChallengeAddresses(
        decoded.challengeId,
        decoded.mint,
        config.programId,
      );
      if (derived.challenge !== entry.pubkey) {
        continue;
      }
      let decimals = decimalsCache.get(decoded.mint);
      if (decimals === undefined) {
        try {
          decimals = await fetchMintDecimals(decoded.mint);
        } catch {
          decimals = 0;
        }
        decimalsCache.set(decoded.mint, decimals);
      }
      details.push(
        mapDecodedChallengeToDetail(decoded, entry.pubkey, nowMs, decimals),
      );
    } catch {
      // Skip accounts that do not match the verified public layout.
    }
  }
  return details;
}

export async function getChainCatalogStatus(): Promise<ChainCatalogStatus> {
  const config = getSolanaConfig();
  const cluster = await probeDevnetCluster();
  const program = await probeConfiguredProgram();

  let message =
    "No compatible ClueRaid game program is configured. Devnet discovery is idle, and demo fixtures remain separate.";
  if (!cluster.ok) {
    message = cluster.error ?? "Devnet RPC is unavailable.";
  } else if (!config.programId) {
    message =
      "Devnet RPC is reachable. No verified ClueRaid program ID is configured, so no on-chain challenges are listed.";
  } else if (!config.readsEnabled) {
    message =
      "A program ID is configured, but public Challenge decoding stays disabled until NEXT_PUBLIC_CLUERAID_VERIFIED_LAYOUT=option-b-challenge-v1.";
  } else if (program.error) {
    message = program.error;
  } else {
    message =
      "Reading public Challenge accounts from the configured Devnet program.";
  }

  return {
    clusterOk: cluster.ok,
    clusterError: cluster.error,
    genesisHash: cluster.genesisHash,
    programId: config.programId,
    programExists: program.exists,
    programAccountCount: program.accountCount,
    readsEnabled: config.readsEnabled && cluster.ok,
    message,
  };
}

export const chainChallengeRepository: ChallengeReadRepository = {
  async listChallenges(): Promise<Challenge[]> {
    const details = await loadDecodedChallenges();
    return details.map(toChallengeSummary);
  },

  async getChallengeById(id: string): Promise<ChallengeDetail | null> {
    if (!/^[0-9]+$/.test(id)) {
      return null;
    }

    const config = getSolanaConfig();
    if (!config.readsEnabled || !config.programId) {
      return null;
    }

    const challengeAddress = await deriveChallengeAddress(
      BigInt(id),
      config.programId,
    );
    const account = await fetchAccount(challengeAddress);
    if (!account || account.owner !== config.programId) {
      return null;
    }

    const decoded = decodeOptionBChallengeAccount(account.data);
    if (decoded.challengeId.toString() !== id) {
      return null;
    }
    const derived = await deriveChallengeAddresses(
      decoded.challengeId,
      decoded.mint,
      config.programId,
    );
    if (derived.challenge !== challengeAddress) {
      return null;
    }

    let decimals = 0;
    try {
      decimals = await fetchMintDecimals(decoded.mint);
    } catch {
      decimals = 0;
    }
    return mapDecodedChallengeToDetail(
      decoded,
      challengeAddress,
      Date.now(),
      decimals,
    );
  },

  async getChallengeIdentity(id: string): Promise<ChallengeIdentity | null> {
    const challenge = await this.getChallengeById(id);
    if (!challenge) {
      return null;
    }
    return {
      id: challenge.id,
      title: challenge.title,
      summary: challenge.summary,
    };
  },

  async getFeaturedChallenge(): Promise<ChallengeDetail | null> {
    const details = await loadDecodedChallenges();
    return details[0] ?? null;
  },

  async listChallengeIds(): Promise<string[]> {
    const details = await loadDecodedChallenges();
    return details.map((challenge) => challenge.id);
  },
};
