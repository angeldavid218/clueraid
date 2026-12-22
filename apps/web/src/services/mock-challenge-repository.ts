import { connection } from "next/server";
import {
  materializeChallenge,
  mockChallengeFixtures,
} from "@/lib/mock-data/challenges";
import { toChallengeSummary } from "@/lib/read-model/public-challenge";
import type { ChallengeDetail } from "@/lib/types/challenge";
import type { ChallengeReadRepository } from "@/services/challenge-read-repository";

async function loadMaterialized(): Promise<ChallengeDetail[]> {
  await connection();
  const nowMs = Date.now();
  return mockChallengeFixtures.map((fixture) =>
    materializeChallenge(fixture, nowMs),
  );
}

export const mockChallengeRepository: ChallengeReadRepository = {
  async listChallenges() {
    const challenges = await loadMaterialized();
    return challenges.map(toChallengeSummary);
  },

  async getChallengeById(id: string) {
    const challenges = await loadMaterialized();
    return challenges.find((challenge) => challenge.id === id) ?? null;
  },

  async getChallengeIdentity(id: string) {
    const fixture = mockChallengeFixtures.find((challenge) => challenge.id === id);
    if (!fixture) {
      return null;
    }
    return {
      id: fixture.id,
      title: fixture.title,
      summary: fixture.summary,
    };
  },

  async getFeaturedChallenge() {
    const challenges = await loadMaterialized();
    return challenges.find((challenge) => challenge.featured) ?? null;
  },

  async listChallengeIds() {
    return mockChallengeFixtures.map((challenge) => challenge.id);
  },
};

export const challengeReadRepository: ChallengeReadRepository =
  mockChallengeRepository;
