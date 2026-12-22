import {
  toChallengeDetail,
  type PublicChallengeRecord,
} from "@/lib/read-model/public-challenge";
import type {
  ChallengeCategory,
  ChallengeClue,
  ChallengeDetail,
  ChallengeDifficulty,
  ChallengePresentationState,
  ChallengePrize,
} from "@/lib/types/challenge";

export type ChallengeFixture = {
  id: string;
  title: string;
  summary: string;
  description: string;
  presentationState: ChallengePresentationState;
  difficulty: ChallengeDifficulty;
  category: ChallengeCategory;
  prize: ChallengePrize;
  featured: boolean;
  startsInHours: number;
  deadlineInHours: number;
  playerCount: number;
  creatorPlaceholder: string;
  rewardNote: string;
  rules: string[];
  clues: ChallengeClue[];
  finalizedWinnerLabel: string | null;
};

const simulatedPrize = (amount: number): ChallengePrize => ({
  amount,
  asset: "USDC",
  simulated: true,
});

const sharedRewardNote =
  "This prize is a simulated test-token amount for the UI-3 prototype. It is not a funded onchain vault and cannot be claimed.";

const sharedRules = [
  "Read every published clue before submitting an attempt.",
  "The first eligible correct solve would win in a future live game.",
  "This prototype records no verified winner from a player guess.",
  "Guesses stay in the browser session and are not sent to a server.",
];

export const mockChallengeFixtures: ChallengeFixture[] = [
  {
    id: "genesis-vault",
    title: "Genesis Vault",
    summary:
      "The opening raid. A sealed archive, three public clues, and a simulated prize waiting behind the first lock.",
    description:
      "Genesis Vault is the flagship practice raid. The lobby plaque, night-shift log, and inner-door sequence are all public. Reconstruct the phrase that would open the vault in a live match. This page is a visual and interaction prototype only.",
    presentationState: "active",
    difficulty: "cipher",
    category: "vault",
    prize: simulatedPrize(2500),
    featured: true,
    startsInHours: -72,
    deadlineInHours: 240,
    playerCount: 128,
    creatorPlaceholder: "DemoCreator · Genesis Desk",
    rewardNote: sharedRewardNote,
    rules: sharedRules,
    finalizedWinnerLabel: null,
    clues: [
      {
        id: "gv-1",
        order: 1,
        title: "Lobby plaque",
        body: "The brass plate lists four founding years. Only one year is written with every digit unique. Read that year from right to left.",
      },
      {
        id: "gv-2",
        order: 2,
        title: "Night-shift log",
        body: "The guard counted unlit cameras on the east corridor, then added the number of locked service doors. The sum is a single digit.",
      },
      {
        id: "gv-3",
        order: 3,
        title: "Inner seal",
        body: "The vault motto has five words. Take the first letter of each word, then shift every letter forward by the night-shift digit.",
      },
    ],
  },
  {
    id: "midnight-cipher",
    title: "Midnight Cipher",
    summary:
      "A radio intercept from a closed gallery. Decode the cadence before the last exhibit light goes dark.",
    description:
      "Midnight Cipher hides a short phrase inside a looping gallery announcement. Players compare the printed transcript with the clock chimes listed in the second clue.",
    presentationState: "active",
    difficulty: "operative",
    category: "cipher",
    prize: simulatedPrize(800),
    featured: false,
    startsInHours: -36,
    deadlineInHours: 96,
    playerCount: 86,
    creatorPlaceholder: "DemoCreator · Night Gallery",
    rewardNote: sharedRewardNote,
    rules: sharedRules,
    finalizedWinnerLabel: null,
    clues: [
      {
        id: "mc-1",
        order: 1,
        title: "Gallery transcript",
        body: "The announcement repeats the same seven words, but one word is always spoken a half-beat late.",
      },
      {
        id: "mc-2",
        order: 2,
        title: "Clock chimes",
        body: "Count the chimes after midnight, then ignore any chime that lands on an even minute.",
      },
    ],
  },
  {
    id: "broken-compass",
    title: "The Broken Compass",
    summary:
      "A beginner raid through museum labels and a compass that never points north.",
    description:
      "The Broken Compass is designed as a first solve. Every clue is written in plain language, and the route through the floor plan is short.",
    presentationState: "active",
    difficulty: "initiate",
    category: "expedition",
    prize: simulatedPrize(250),
    featured: false,
    startsInHours: -24,
    deadlineInHours: 72,
    playerCount: 214,
    creatorPlaceholder: "DemoCreator · Field Kit",
    rewardNote: sharedRewardNote,
    rules: sharedRules,
    finalizedWinnerLabel: null,
    clues: [
      {
        id: "bc-1",
        order: 1,
        title: "Floor plan",
        body: "Start at the west stair. The compass marks four rooms, but only three labels match the directory.",
      },
      {
        id: "bc-2",
        order: 2,
        title: "Directory mismatch",
        body: "The room whose label is missing from the directory holds the next heading.",
      },
    ],
  },
  {
    id: "obsidian-index",
    title: "Obsidian Index",
    summary:
      "A blacksite catalog that opens only after the index cards are restored to their original order.",
    description:
      "Obsidian Index is scheduled, not yet open. The published briefing is visible so players can study the catalog rules before the start time.",
    presentationState: "upcoming",
    difficulty: "blacksite",
    category: "archive",
    prize: simulatedPrize(5000),
    featured: false,
    startsInHours: 48,
    deadlineInHours: 360,
    playerCount: 41,
    creatorPlaceholder: "DemoCreator · Archive Wing",
    rewardNote: sharedRewardNote,
    rules: sharedRules,
    finalizedWinnerLabel: null,
    clues: [
      {
        id: "oi-1",
        order: 1,
        title: "Catalog brief",
        body: "Index cards are numbered, but the numbers were stamped after the cards were shuffled. Restore the original filing rule first.",
      },
    ],
  },
  {
    id: "salt-archive",
    title: "Salt Archive",
    summary:
      "Tide charts, cargo stamps, and a ledger that only balances at low water.",
    description:
      "Salt Archive is an active mid-tier raid. Players cross-check shipping marks against the tide table posted in the harbor office.",
    presentationState: "active",
    difficulty: "operative",
    category: "archive",
    prize: simulatedPrize(1200),
    featured: false,
    startsInHours: -96,
    deadlineInHours: 168,
    playerCount: 97,
    creatorPlaceholder: "DemoCreator · Harbor Office",
    rewardNote: sharedRewardNote,
    rules: sharedRules,
    finalizedWinnerLabel: null,
    clues: [
      {
        id: "sa-1",
        order: 1,
        title: "Tide table",
        body: "Low water arrives twice. Use the second low-water hour, not the first.",
      },
      {
        id: "sa-2",
        order: 2,
        title: "Cargo stamps",
        body: "Three crates share a harbor mark. Only the crate sealed after low water is part of the phrase.",
      },
      {
        id: "sa-3",
        order: 3,
        title: "Unbalanced ledger",
        body: "The ledger balances when the missing line is restored. The missing line is a place name, not a number.",
      },
    ],
  },
  {
    id: "echo-chamber",
    title: "Echo Chamber",
    summary:
      "A mock board that already shows a submitted demo attempt, with no verification result.",
    description:
      "Echo Chamber demonstrates the attempt-submitted presentation. The fixture records that a demo attempt exists. It does not say whether any phrase was correct.",
    presentationState: "attempt_submitted",
    difficulty: "operative",
    category: "signal",
    prize: simulatedPrize(950),
    featured: false,
    startsInHours: -18,
    deadlineInHours: 54,
    playerCount: 63,
    creatorPlaceholder: "DemoCreator · Echo Desk",
    rewardNote: sharedRewardNote,
    rules: sharedRules,
    finalizedWinnerLabel: null,
    clues: [
      {
        id: "ec-1",
        order: 1,
        title: "Return interval",
        body: "The chamber answers after a fixed delay. Count only the replies that arrive before the second bell.",
      },
      {
        id: "ec-2",
        order: 2,
        title: "Quiet wall",
        body: "One wall never echoes. Face that wall and read the carved direction.",
      },
    ],
  },
  {
    id: "night-ledger",
    title: "Night Ledger",
    summary:
      "A closed mock raid waiting on a result. The winner is intentionally unpublished.",
    description:
      "Night Ledger is in the awaiting-settlement presentation. Attempts are closed. The interface does not reveal a winner until a fixture is marked settled or claimed.",
    presentationState: "awaiting_settlement",
    difficulty: "cipher",
    category: "archive",
    prize: simulatedPrize(1600),
    featured: false,
    startsInHours: -120,
    deadlineInHours: 12,
    playerCount: 77,
    creatorPlaceholder: "DemoCreator · Night Desk",
    rewardNote: sharedRewardNote,
    rules: sharedRules,
    finalizedWinnerLabel: null,
    clues: [
      {
        id: "nl-1",
        order: 1,
        title: "Unposted total",
        body: "The ledger lists three night shifts. The missing total is a room number, not a currency amount.",
      },
    ],
  },
  {
    id: "hollow-signal",
    title: "Hollow Signal",
    summary:
      "A settled relay puzzle. The mock fixture publishes a finalized display winner.",
    description:
      "Hollow Signal is marked settled in this mock dataset so the interface can show a finalized result. The winner label is fixture data, not the outcome of a player guess.",
    presentationState: "settled",
    difficulty: "cipher",
    category: "signal",
    prize: simulatedPrize(1800),
    featured: false,
    startsInHours: -240,
    deadlineInHours: -12,
    playerCount: 163,
    creatorPlaceholder: "DemoCreator · Relay Desk",
    rewardNote: sharedRewardNote,
    rules: sharedRules,
    finalizedWinnerLabel: "DemoWinner · Relay Desk",
    clues: [
      {
        id: "hs-1",
        order: 1,
        title: "Relay burst",
        body: "The burst repeats every eleven seconds. The silent interval is the key length.",
      },
      {
        id: "hs-2",
        order: 2,
        title: "Call sign",
        body: "The station signed off with a color, a metal, and a direction. Keep that order.",
      },
    ],
  },
  {
    id: "glass-archive",
    title: "Glass Archive",
    summary:
      "A claimed mock raid. The prize display is closed and no tokens moved.",
    description:
      "Glass Archive demonstrates the claimed presentation. The simulated prize is marked claimed in the fixture only.",
    presentationState: "claimed",
    difficulty: "initiate",
    category: "archive",
    prize: simulatedPrize(600),
    featured: false,
    startsInHours: -300,
    deadlineInHours: -48,
    playerCount: 91,
    creatorPlaceholder: "DemoCreator · Glass Wing",
    rewardNote: sharedRewardNote,
    rules: sharedRules,
    finalizedWinnerLabel: "DemoWinner · Glass Wing",
    clues: [
      {
        id: "ga-1",
        order: 1,
        title: "Frosted case",
        body: "Only one case is clear. The number etched on its base is the last token of the phrase.",
      },
    ],
  },
  {
    id: "last-lantern",
    title: "Last Lantern",
    summary:
      "An expired courtyard raid. The mock prize is treated as refunded.",
    description:
      "Last Lantern expired without a finalized winner in this mock set. The page demonstrates the expired and refunded presentation.",
    presentationState: "expired_refunded",
    difficulty: "initiate",
    category: "expedition",
    prize: simulatedPrize(400),
    featured: false,
    startsInHours: -360,
    deadlineInHours: -72,
    playerCount: 72,
    creatorPlaceholder: "DemoCreator · Courtyard",
    rewardNote: sharedRewardNote,
    rules: sharedRules,
    finalizedWinnerLabel: null,
    clues: [
      {
        id: "ll-1",
        order: 1,
        title: "Lantern map",
        body: "Five lanterns ring the courtyard. The unlit lantern faces the oldest doorway.",
      },
    ],
  },
  {
    id: "vault-13",
    title: "Vault 13 — Signal Maze",
    summary:
      "A high-stakes maze of frequencies. Follow the quiet channel, not the loudest one.",
    description:
      "Vault 13 is the hardest active mock raid. The clues describe a signal maze and reward careful elimination.",
    presentationState: "active",
    difficulty: "blacksite",
    category: "vault",
    prize: simulatedPrize(3200),
    featured: false,
    startsInHours: -12,
    deadlineInHours: 300,
    playerCount: 54,
    creatorPlaceholder: "DemoCreator · Signal Lab",
    rewardNote: sharedRewardNote,
    rules: sharedRules,
    finalizedWinnerLabel: null,
    clues: [
      {
        id: "v13-1",
        order: 1,
        title: "Channel list",
        body: "Nine channels are listed. Discard any channel whose frequency is divisible by three.",
      },
      {
        id: "v13-2",
        order: 2,
        title: "Quiet interval",
        body: "The remaining channels pulse. The correct path is the channel with the longest silence.",
      },
      {
        id: "v13-3",
        order: 3,
        title: "Maze exit",
        body: "The exit phrase is assembled from the channel name, the silence length, and the maze heading.",
      },
    ],
  },
];

export function materializeChallenge(
  fixture: ChallengeFixture,
  nowMs: number,
): ChallengeDetail {
  const hour = 3_600_000;
  const record: PublicChallengeRecord = {
    id: fixture.id,
    title: fixture.title,
    summary: fixture.summary,
    description: fixture.description,
    difficulty: fixture.difficulty,
    category: fixture.category,
    prize: fixture.prize,
    featured: fixture.featured,
    startsAt: new Date(nowMs + fixture.startsInHours * hour).toISOString(),
    deadline: new Date(nowMs + fixture.deadlineInHours * hour).toISOString(),
    playerCount: fixture.playerCount,
    creatorPlaceholder: fixture.creatorPlaceholder,
    rewardNote: fixture.rewardNote,
    rules: fixture.rules,
    clues: fixture.clues,
    source: "demo",
    creatorAddress: null,
    winnerAddress: null,
    chainStatus: null,
    challengeAccount: null,
    mintAddress: null,
    vaultAddress: null,
    sessionAddress: null,
    expiresAtUnix: null,
    prizeRaw: null,
  };

  return toChallengeDetail(record, {
    presentationState: fixture.presentationState,
    finalizedWinnerLabel: fixture.finalizedWinnerLabel,
  });
}
