import type { Metadata } from "next";
import { Suspense } from "react";
import { ChallengeGridSkeleton } from "@/components/challenge/ChallengeCardSkeleton";
import { ChainStatusBanner } from "@/components/ui/ChainStatusBanner";
import { MockDataBanner } from "@/components/ui/MockDataBanner";
import { ExploreChallenges } from "@/features/explore/ExploreChallenges";
import { loadChallengeCatalog } from "@/services/challenge-catalog";

export const metadata: Metadata = {
  title: "Explore Challenges",
  description:
    "Browse Devnet challenge records when a verified program is configured, and keep demo fixtures separate.",
};

async function ExploreContent() {
  const catalog = await loadChallengeCatalog();
  return (
    <div className="space-y-8">
      <ChainStatusBanner status={catalog.status} error={catalog.chainError} />
      <section>
        <h2 className="font-display text-2xl">Devnet records</h2>
        <p className="mt-2 text-sm text-muted">
          These rows come from public Challenge accounts when a verified program
          layout is configured. Experimental milestone programs are not listed.
        </p>
        <div className="mt-4">
          <ExploreChallenges
            challenges={catalog.chain}
            emptyTitle="No Devnet challenges listed"
            emptyDescription={catalog.status.message}
            controlIdPrefix="devnet-challenge"
          />
        </div>
      </section>
      <section>
        <h2 className="font-display text-2xl">Demo fixtures</h2>
        <div className="mt-3">
          <MockDataBanner />
        </div>
        <div className="mt-4">
          <ExploreChallenges
            challenges={catalog.demo}
            showControls={false}
          />
        </div>
      </section>
    </div>
  );
}

export default function ChallengesPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <p className="text-xs tracking-[0.2em] text-primary uppercase">Explore</p>
      <h1 className="mt-3 font-display text-4xl tracking-tight">Challenges</h1>
      <p className="mt-3 max-w-2xl text-muted">
        Filter and sort public raids by presentation state, difficulty, category,
        and title. Devnet records and demo fixtures are listed separately. Public
        filters stay in the URL.
      </p>
      <div className="mt-6">
        <Suspense fallback={<ChallengeGridSkeleton />}>
          <ExploreContent />
        </Suspense>
      </div>
    </div>
  );
}
