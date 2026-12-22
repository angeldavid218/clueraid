"use client";

import { Search } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { ChallengeCard } from "@/components/challenge/ChallengeCard";
import { Stagger, StaggerItem } from "@/components/motion/Stagger";
import { EmptyState } from "@/components/ui/EmptyState";
import type { Challenge } from "@/lib/types/challenge";
import {
  DEFAULT_DISCOVERY_FILTERS,
  readDiscoveryFilters,
  writeDiscoveryFilters,
  type DiscoveryFilters,
} from "@/lib/utils/discovery-filters";
import {
  CATEGORY_FILTERS,
  CATEGORY_LABELS,
  DIFFICULTY_FILTERS,
  DIFFICULTY_LABELS,
  PRESENTATION_FILTERS,
  PRESENTATION_LABELS,
  SORT_OPTIONS,
} from "@/lib/utils/labels";

function sortChallenges(challenges: Challenge[], sort: DiscoveryFilters["sort"]) {
  const copy = [...challenges];
  copy.sort((left, right) => {
    switch (sort) {
      case "prize_desc":
        return right.prize.amount - left.prize.amount;
      case "prize_asc":
        return left.prize.amount - right.prize.amount;
      case "title":
        return left.title.localeCompare(right.title);
      case "newest":
        return new Date(right.startsAt).getTime() - new Date(left.startsAt).getTime();
      case "ending_soon":
      default: {
        const ended = new Set([
          "settled",
          "claimed",
          "expired_refunded",
        ]);
        const leftEnded = ended.has(left.presentationState);
        const rightEnded = ended.has(right.presentationState);
        if (leftEnded !== rightEnded) {
          return leftEnded ? 1 : -1;
        }
        return new Date(left.deadline).getTime() - new Date(right.deadline).getTime();
      }
    }
  });
  return copy;
}

export function ExploreChallenges({
  challenges,
  emptyTitle = "No challenges match",
  emptyDescription = "Try another title, status, difficulty, or category. Demo fixtures and Devnet records are filtered separately.",
  showControls = true,
  controlIdPrefix = "challenge",
}: {
  challenges: Challenge[];
  emptyTitle?: string;
  emptyDescription?: string;
  showControls?: boolean;
  controlIdPrefix?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = readDiscoveryFilters(searchParams);

  function updateFilters(next: DiscoveryFilters) {
    const query = writeDiscoveryFilters(next);
    router.replace(query.length > 0 ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }

  const filtered = useMemo(() => {
    const normalized = filters.query.trim().toLowerCase();
    const matches = challenges.filter((challenge) => {
      const matchesQuery =
        normalized.length === 0 ||
        challenge.title.toLowerCase().includes(normalized);
      const matchesState =
        filters.state === "all" || challenge.presentationState === filters.state;
      const matchesDifficulty =
        filters.difficulty === "all" ||
        challenge.difficulty === filters.difficulty;
      const matchesCategory =
        filters.category === "all" || challenge.category === filters.category;
      return (
        matchesQuery && matchesState && matchesDifficulty && matchesCategory
      );
    });
    return sortChallenges(matches, filters.sort);
  }, [challenges, filters]);

  return (
    <div>
      {showControls ? (
      <form
        className="grid gap-3 rounded-2xl border border-base-300 bg-base-200 p-4 md:grid-cols-2 xl:grid-cols-5"
        onSubmit={(event) => event.preventDefault()}
      >
        <label className="form-control w-full xl:col-span-2" htmlFor={`${controlIdPrefix}-search`}>
          <span className="mb-1.5 text-xs tracking-wide text-muted uppercase">
            Search by title
          </span>
          <span className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <input
              id={`${controlIdPrefix}-search`}
              type="search"
              value={filters.query}
              onChange={(event) =>
                updateFilters({ ...filters, query: event.target.value })
              }
              className="input w-full border-base-300 bg-base-100 pl-9"
              placeholder="Genesis Vault"
              autoComplete="off"
            />
          </span>
        </label>
        <label className="form-control w-full" htmlFor={`${controlIdPrefix}-status`}>
          <span className="mb-1.5 text-xs tracking-wide text-muted uppercase">
            Status
          </span>
          <select
            id={`${controlIdPrefix}-status`}
            className="select w-full border-base-300 bg-base-100"
            value={filters.state}
            onChange={(event) =>
              updateFilters({
                ...filters,
                state: event.target.value as DiscoveryFilters["state"],
              })
            }
          >
            {PRESENTATION_FILTERS.map((value) => (
              <option key={value} value={value}>
                {value === "all" ? "All statuses" : PRESENTATION_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="form-control w-full" htmlFor={`${controlIdPrefix}-difficulty`}>
          <span className="mb-1.5 text-xs tracking-wide text-muted uppercase">
            Difficulty
          </span>
          <select
            id={`${controlIdPrefix}-difficulty`}
            className="select w-full border-base-300 bg-base-100"
            value={filters.difficulty}
            onChange={(event) =>
              updateFilters({
                ...filters,
                difficulty: event.target.value as DiscoveryFilters["difficulty"],
              })
            }
          >
            {DIFFICULTY_FILTERS.map((value) => (
              <option key={value} value={value}>
                {value === "all" ? "All difficulties" : DIFFICULTY_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="form-control w-full" htmlFor={`${controlIdPrefix}-category`}>
          <span className="mb-1.5 text-xs tracking-wide text-muted uppercase">
            Category
          </span>
          <select
            id={`${controlIdPrefix}-category`}
            className="select w-full border-base-300 bg-base-100"
            value={filters.category}
            onChange={(event) =>
              updateFilters({
                ...filters,
                category: event.target.value as DiscoveryFilters["category"],
              })
            }
          >
            {CATEGORY_FILTERS.map((value) => (
              <option key={value} value={value}>
                {value === "all" ? "All categories" : CATEGORY_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="form-control w-full md:col-span-2 xl:col-span-5" htmlFor={`${controlIdPrefix}-sort`}>
          <span className="mb-1.5 text-xs tracking-wide text-muted uppercase">
            Sort
          </span>
          <select
            id={`${controlIdPrefix}-sort`}
            className="select w-full border-base-300 bg-base-100 md:max-w-xs"
            value={filters.sort}
            onChange={(event) =>
              updateFilters({
                ...filters,
                sort: event.target.value as DiscoveryFilters["sort"],
              })
            }
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </form>
      ) : null}

      <p className="mt-4 text-sm text-muted" aria-live="polite">
        {filtered.length} challenge{filtered.length === 1 ? "" : "s"} shown
      </p>

      {filtered.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title={emptyTitle}
            description={emptyDescription}
            actionLabel="Reset filters"
            onAction={() => updateFilters(DEFAULT_DISCOVERY_FILTERS)}
          />
        </div>
      ) : (
        <Stagger className="mt-6 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((challenge) => (
            <StaggerItem key={challenge.id}>
              <ChallengeCard
                challenge={challenge}
                featured={challenge.featured}
              />
            </StaggerItem>
          ))}
        </Stagger>
      )}
    </div>
  );
}
