import { cache } from "react";
import { connection } from "next/server";
import { toChallengeSummary } from "@/lib/read-model/public-challenge";
import type { Challenge, ChallengeDetail } from "@/lib/types/challenge";
import {
  chainChallengeRepository,
  getChainCatalogStatus,
  type ChainCatalogStatus,
} from "@/services/chain-challenge-repository";
import { mockChallengeRepository } from "@/services/mock-challenge-repository";
import type { ChallengeIdentity } from "@/services/challenge-read-repository";

export type ChallengeCatalog = {
  demo: Challenge[];
  chain: Challenge[];
  status: ChainCatalogStatus;
  chainError: string | null;
};

export async function loadChallengeCatalog(): Promise<ChallengeCatalog> {
  await connection();
  const [demoDetails, status] = await Promise.all([
    mockChallengeRepository.listChallenges(),
    getChainCatalogStatus(),
  ]);

  let chain: Challenge[] = [];
  let chainError: string | null = status.clusterOk ? null : status.clusterError;

  if (status.readsEnabled) {
    try {
      chain = await chainChallengeRepository.listChallenges();
    } catch (error) {
      chainError =
        error instanceof Error
          ? error.message
          : "Devnet challenge discovery failed.";
    }
  }

  return {
    demo: demoDetails,
    chain,
    status,
    chainError,
  };
}

export const getChallengeDetailById = cache(async function getChallengeDetailById(
  id: string,
): Promise<ChallengeDetail | null> {
  await connection();
  const demo = await mockChallengeRepository.getChallengeById(id);
  if (demo) {
    return demo;
  }

  return chainChallengeRepository.getChallengeById(id);
});

export async function getChallengeIdentityById(
  id: string,
): Promise<ChallengeIdentity | null> {
  const demo = await mockChallengeRepository.getChallengeIdentity(id);
  if (demo) {
    return demo;
  }
  const detail = await getChallengeDetailById(id);
  if (!detail) {
    return null;
  }
  return {
    id: detail.id,
    title: detail.title,
    summary: detail.summary,
  };
}

export async function listKnownChallengeIds(): Promise<string[]> {
  const demoIds = await mockChallengeRepository.listChallengeIds();
  const status = await getChainCatalogStatus();
  if (!status.readsEnabled) {
    return demoIds;
  }
  try {
    const chainIds = await chainChallengeRepository.listChallengeIds();
    return [...demoIds, ...chainIds];
  } catch {
    return demoIds;
  }
}

export { toChallengeSummary };
