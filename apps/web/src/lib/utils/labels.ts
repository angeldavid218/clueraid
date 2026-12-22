import type {
  ChallengeCategory,
  ChallengeDifficulty,
  ChallengePresentationState,
} from "@/lib/types/challenge";

export const PRESENTATION_LABELS: Record<ChallengePresentationState, string> = {
  upcoming: "Upcoming",
  active: "Active",
  attempt_submitted: "Attempt submitted",
  awaiting_settlement: "Awaiting settlement",
  settled: "Settled",
  claimed: "Claimed",
  expired_refunded: "Expired / Refunded",
};

export const PRESENTATION_SUMMARIES: Record<ChallengePresentationState, string> =
  {
    upcoming: "This challenge is scheduled and not yet open for attempts.",
    active: "This challenge is open for attempts.",
    attempt_submitted:
      "An attempt was submitted. No verification result is shown from the client.",
    awaiting_settlement:
      "The deadline has passed. No winner is shown until the public status is Settled or Claimed.",
    settled:
      "The public Challenge status is Settled. The recorded winner comes from L1 finalize.",
    claimed:
      "The public Challenge status is Claimed. The prize has already been paid.",
    expired_refunded:
      "The public Challenge status is Refunded. The creator has been paid.",
  };

export const DIFFICULTY_LABELS: Record<ChallengeDifficulty, string> = {
  initiate: "Initiate",
  operative: "Operative",
  cipher: "Cipher",
  blacksite: "Blacksite",
};

export const CATEGORY_LABELS: Record<ChallengeCategory, string> = {
  vault: "Vault",
  cipher: "Cipher",
  expedition: "Expedition",
  signal: "Signal",
  archive: "Archive",
};

export const PRESENTATION_FILTERS: Array<ChallengePresentationState | "all"> = [
  "all",
  "upcoming",
  "active",
  "attempt_submitted",
  "awaiting_settlement",
  "settled",
  "claimed",
  "expired_refunded",
];

export const DIFFICULTY_FILTERS: Array<ChallengeDifficulty | "all"> = [
  "all",
  "initiate",
  "operative",
  "cipher",
  "blacksite",
];

export const CATEGORY_FILTERS: Array<ChallengeCategory | "all"> = [
  "all",
  "vault",
  "cipher",
  "expedition",
  "signal",
  "archive",
];

export const SORT_OPTIONS = [
  { value: "ending_soon", label: "Ending soon" },
  { value: "prize_desc", label: "Prize: high to low" },
  { value: "prize_asc", label: "Prize: low to high" },
  { value: "title", label: "Title" },
  { value: "newest", label: "Recently opened" },
] as const;

export type ChallengeSort = (typeof SORT_OPTIONS)[number]["value"];
