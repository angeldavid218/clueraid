import Link from "next/link";
import { ChallengeCard } from "@/components/challenge/ChallengeCard";
import { Stagger, StaggerItem } from "@/components/motion/Stagger";
import type { Challenge } from "@/lib/types/challenge";

export function DiscoveryPreview({ challenges }: { challenges: Challenge[] }) {
  return (
    <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs tracking-[0.2em] text-primary uppercase">Discovery</p>
          <h2 className="mt-3 font-display text-3xl tracking-tight">Open raids</h2>
          <p className="mt-2 max-w-xl text-muted">
            A preview of fictional challenges across presentation states,
            difficulties, and categories.
          </p>
        </div>
        <Link href="/challenges" className="btn btn-outline border-base-300">
          Browse all challenges
        </Link>
      </div>
      <Stagger className="mt-8 grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {challenges.map((challenge) => (
          <StaggerItem key={challenge.id}>
            <ChallengeCard
              challenge={challenge}
              featured={challenge.featured}
            />
          </StaggerItem>
        ))}
      </Stagger>
    </section>
  );
}
