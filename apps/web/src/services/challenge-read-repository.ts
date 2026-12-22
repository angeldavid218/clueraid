import type { Challenge, ChallengeDetail } from "@/lib/types/challenge";

export type ChallengeIdentity = {
  id: string;
  title: string;
  summary: string;
};

export type ChallengeReadRepository = {
  listChallenges: () => Promise<Challenge[]>;
  getChallengeById: (id: string) => Promise<ChallengeDetail | null>;
  getChallengeIdentity: (id: string) => Promise<ChallengeIdentity | null>;
  getFeaturedChallenge: () => Promise<ChallengeDetail | null>;
  listChallengeIds: () => Promise<string[]>;
};
