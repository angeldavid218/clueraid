import Link from "next/link";
import { ArrowRight, Clock3, Users } from "lucide-react";
import { CategoryBadge } from "@/components/challenge/CategoryBadge";
import { DifficultyBadge } from "@/components/challenge/DifficultyBadge";
import { PrizeAmount } from "@/components/challenge/PrizeAmount";
import { StatusBadge } from "@/components/challenge/StatusBadge";
import { HoverLift } from "@/components/motion/HoverLift";
import { Countdown } from "@/components/ui/Countdown";
import type { Challenge } from "@/lib/types/challenge";
import { formatPlayerCount } from "@/lib/utils/format";
import {
  countdownLabel,
  countdownTarget,
} from "@/lib/utils/gameplay";
import { PRESENTATION_SUMMARIES } from "@/lib/utils/labels";
import { cn } from "@/lib/utils/cn";

export function ChallengeCard({
  challenge,
  featured = false,
}: {
  challenge: Challenge;
  featured?: boolean;
}) {
  const target = countdownTarget(
    challenge.presentationState,
    challenge.startsAt,
    challenge.deadline,
  );

  return (
    <HoverLift className="h-full">
      <article
        className={cn(
          "flex h-full flex-col rounded-2xl border bg-base-200 p-5 shadow-[var(--clueraid-shadow-vault)]",
          featured
            ? "border-primary/30 bg-[linear-gradient(180deg,rgb(0_229_168_/_0.06),transparent_42%)]"
            : "border-base-300",
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          {challenge.source === "devnet" ? (
            <span className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-xs font-medium tracking-wide text-primary uppercase">
              Devnet
            </span>
          ) : (
            <span className="rounded-full border border-secondary/30 bg-secondary/10 px-2.5 py-0.5 text-xs font-medium tracking-wide text-secondary uppercase">
              Demo fixture
            </span>
          )}
          {featured ? (
            <span className="rounded-full border border-secondary/30 bg-secondary/10 px-2.5 py-0.5 text-xs font-medium tracking-wide text-secondary uppercase">
              Featured
            </span>
          ) : null}
          <StatusBadge state={challenge.presentationState} />
          <DifficultyBadge difficulty={challenge.difficulty} />
          <CategoryBadge category={challenge.category} />
        </div>

        <h3 className="mt-4 font-display text-2xl tracking-tight">
          <Link href={`/challenges/${challenge.id}`} className="hover:text-primary">
            {challenge.title}
          </Link>
        </h3>
        <p className="mt-2 text-sm leading-6 text-muted">{challenge.summary}</p>
        <p className="mt-3 flex-1 text-xs leading-5 text-muted">
          {PRESENTATION_SUMMARIES[challenge.presentationState]}
        </p>

        <div className="mt-5 space-y-4 border-t border-base-300 pt-4">
          <PrizeAmount prize={challenge.prize} size="sm" />
          <Countdown
            deadline={target}
            label={countdownLabel(challenge.presentationState)}
            endedLabel={
              challenge.presentationState === "upcoming" ? "Open" : "Ended"
            }
          />
        </div>

        <div className="mt-4 flex items-center justify-between gap-3 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <Users className="size-3.5" aria-hidden="true" />
            {formatPlayerCount(challenge.playerCount, challenge.source)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Clock3 className="size-3.5" aria-hidden="true" />
            {challenge.source === "devnet" ? "Devnet schedule" : "Relative demo schedule"}
          </span>
        </div>

        <Link
          href={`/challenges/${challenge.id}`}
          className="btn btn-sm mt-5 border-primary/30 bg-base-300 text-primary hover:bg-primary hover:text-primary-content"
        >
          View challenge
          <ArrowRight className="size-4" aria-hidden="true" />
        </Link>
      </article>
    </HoverLift>
  );
}
