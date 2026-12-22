import { getSolanaConfig } from "@/lib/solana/config";
import type {
  ChallengeCategory,
  ChallengeDifficulty,
} from "@/lib/types/challenge";
import {
  createAndSealChallenge,
  type CreateFlowResult,
} from "@/services/onchain-game";
import type { WalletActionContext } from "@/services/wallet-context";

export type CreateChallengePublicDraft = {
  title: string;
  description: string;
  category: ChallengeCategory;
  difficulty: ChallengeDifficulty;
  clues: Array<{ title: string; body: string }>;
  amount: number;
  amountUi: string;
  expiresAt: string;
  mint: string;
  clueUri: string;
};

export type CreateChallengeResult = CreateFlowResult;

export type CreateChallengePort = {
  createChallenge: (
    draft: CreateChallengePublicDraft,
    secret: string,
    wallet: WalletActionContext | null,
    resumeChallengeId?: string | null,
  ) => Promise<CreateChallengeResult>;
};

export const blockedCreateChallengePort: CreateChallengePort = {
  async createChallenge(): Promise<CreateChallengeResult> {
    return {
      status: "blocked_unavailable",
      message:
        "On-chain creation is disabled. No transaction was built and the secret answer was not sent.",
      signature: null,
      challengeId: null,
      challengeAccount: null,
      stages: [],
    };
  },
};

export const liveCreateChallengePort: CreateChallengePort = {
  async createChallenge(draft, secret, wallet, resumeChallengeId) {
    return createAndSealChallenge({
      wallet,
      mint: draft.mint,
      amountUi: draft.amountUi,
      expiresAtIso: draft.expiresAt,
      clueUri: draft.clueUri,
      secret,
      resumeChallengeId,
    });
  },
};

export const createChallengePort: CreateChallengePort = {
  async createChallenge(draft, secret, wallet, resumeChallengeId) {
    const config = getSolanaConfig();
    if (!config.writes.create) {
      return blockedCreateChallengePort.createChallenge(
        draft,
        secret,
        wallet,
        resumeChallengeId,
      );
    }
    return liveCreateChallengePort.createChallenge(
      draft,
      secret,
      wallet,
      resumeChallengeId,
    );
  },
};
