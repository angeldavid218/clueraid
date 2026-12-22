export type ChallengePresentationState =
  | "upcoming"
  | "active"
  | "attempt_submitted"
  | "awaiting_settlement"
  | "settled"
  | "claimed"
  | "expired_refunded";

export type ChallengeDifficulty =
  | "initiate"
  | "operative"
  | "cipher"
  | "blacksite";

export type ChallengeCategory =
  | "vault"
  | "cipher"
  | "expedition"
  | "signal"
  | "archive";

export type ChallengeSource = "demo" | "devnet";

export type ChallengePrize = {
  amount: number;
  asset: "USDC" | "TEST";
  simulated: boolean;
  decimals?: number;
  rawAmount?: string;
  mint?: string;
};

export type ChallengeClue = {
  id: string;
  order: number;
  title: string;
  body: string;
};

export type ChallengeChainStatus =
  | "active"
  | "settled"
  | "claimed"
  | "refunded";

export type Challenge = {
  id: string;
  title: string;
  summary: string;
  presentationState: ChallengePresentationState;
  difficulty: ChallengeDifficulty;
  category: ChallengeCategory;
  prize: ChallengePrize;
  featured: boolean;
  deadline: string;
  startsAt: string;
  playerCount: number;
  source: ChallengeSource;
};

export type ChallengeDetail = Challenge & {
  description: string;
  clues: ChallengeClue[];
  rules: string[];
  creatorPlaceholder: string;
  rewardNote: string;
  /** Present only when the public record is Settled or Claimed. Never inferred from a guess. */
  finalizedWinnerLabel: string | null;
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
