import type {
  ChallengeCategory,
  ChallengeDifficulty,
  ChallengePresentationState,
} from "@/lib/types/challenge";
import {
  CATEGORY_FILTERS,
  DIFFICULTY_FILTERS,
  PRESENTATION_FILTERS,
  SORT_OPTIONS,
  type ChallengeSort,
} from "@/lib/utils/labels";

export type DiscoveryFilters = {
  query: string;
  state: ChallengePresentationState | "all";
  difficulty: ChallengeDifficulty | "all";
  category: ChallengeCategory | "all";
  sort: ChallengeSort;
};

export const DEFAULT_DISCOVERY_FILTERS: DiscoveryFilters = {
  query: "",
  state: "all",
  difficulty: "all",
  category: "all",
  sort: "ending_soon",
};

const MAX_QUERY_LENGTH = 80;

function isPresentationFilter(
  value: string | null,
): value is ChallengePresentationState | "all" {
  return PRESENTATION_FILTERS.includes(
    value as ChallengePresentationState | "all",
  );
}

function isDifficultyFilter(
  value: string | null,
): value is ChallengeDifficulty | "all" {
  return DIFFICULTY_FILTERS.includes(value as ChallengeDifficulty | "all");
}

function isCategoryFilter(
  value: string | null,
): value is ChallengeCategory | "all" {
  return CATEGORY_FILTERS.includes(value as ChallengeCategory | "all");
}

function isSort(value: string | null): value is ChallengeSort {
  return SORT_OPTIONS.some((option) => option.value === value);
}

export function readDiscoveryFilters(
  params: URLSearchParams | { get(name: string): string | null },
): DiscoveryFilters {
  const rawQuery = params.get("q") ?? "";
  const status = params.get("status");
  const difficulty = params.get("difficulty");
  const category = params.get("category");
  const sort = params.get("sort");

  return {
    query: rawQuery.slice(0, MAX_QUERY_LENGTH),
    state: isPresentationFilter(status) ? status : "all",
    difficulty: isDifficultyFilter(difficulty) ? difficulty : "all",
    category: isCategoryFilter(category) ? category : "all",
    sort: isSort(sort) ? sort : "ending_soon",
  };
}

export function writeDiscoveryFilters(filters: DiscoveryFilters): string {
  const params = new URLSearchParams();
  const query = filters.query.trim().slice(0, MAX_QUERY_LENGTH);

  if (query.length > 0) {
    params.set("q", query);
  }
  if (filters.state !== "all") {
    params.set("status", filters.state);
  }
  if (filters.difficulty !== "all") {
    params.set("difficulty", filters.difficulty);
  }
  if (filters.category !== "all") {
    params.set("category", filters.category);
  }
  if (filters.sort !== "ending_soon") {
    params.set("sort", filters.sort);
  }

  return params.toString();
}
