import type {
  Challenge,
  ChallengeCategory,
  ChallengeChainStatus,
  ChallengeClue,
  ChallengeDetail,
  ChallengeDifficulty,
  ChallengePresentationState,
  ChallengePrize,
  ChallengeSource,
} from "@/lib/types/challenge";

/**
 * Public challenge fields that a read adapter may supply.
 * Presentation state is applied separately. For demo fixtures it is not
 * inferred from an Anchor account status. For Devnet records it is a
 * display mapping of public Challenge.status plus the cluster clock.
 */
export type PublicChallengeRecord = {
  id: string;
  title: string;
  summary: string;
  description: string;
  difficulty: ChallengeDifficulty;
  category: ChallengeCategory;
  prize: ChallengePrize;
  featured: boolean;
  startsAt: string;
  deadline: string;
  playerCount: number;
  creatorPlaceholder: string;
  rewardNote: string;
  rules: string[];
  clues: ChallengeClue[];
  source: ChallengeSource;
  creatorAddress: string | null;
  winnerAddress: string | null;
  chainStatus: ChallengeChainStatus | null;
  challengeAccount: string | null;
  mintAddress: string | null;
  vaultAddress: string | null;
  sessionAddress: string | null;
  expiresAtUnix: string | null;
  prizeRaw: string | null;
};

export type ChallengePresentation = {
  presentationState: ChallengePresentationState;
  finalizedWinnerLabel: string | null;
};

export function toChallengeDetail(
  record: PublicChallengeRecord,
  presentation: ChallengePresentation,
): ChallengeDetail {
  const finalizedWinnerLabel =
    presentation.presentationState === "settled" ||
    presentation.presentationState === "claimed"
      ? presentation.finalizedWinnerLabel
      : null;

  return {
    ...record,
    presentationState: presentation.presentationState,
    finalizedWinnerLabel,
  };
}

export function toChallengeSummary(challenge: ChallengeDetail): Challenge {
  return {
    id: challenge.id,
    title: challenge.title,
    summary: challenge.summary,
    presentationState: challenge.presentationState,
    difficulty: challenge.difficulty,
    category: challenge.category,
    prize: challenge.prize,
    featured: challenge.featured,
    deadline: challenge.deadline,
    startsAt: challenge.startsAt,
    playerCount: challenge.playerCount,
    source: challenge.source,
  };
}
