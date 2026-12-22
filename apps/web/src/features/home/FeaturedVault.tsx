import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { DifficultyBadge } from "@/components/challenge/DifficultyBadge";
import { PrizeAmount } from "@/components/challenge/PrizeAmount";
import { StatusBadge } from "@/components/challenge/StatusBadge";
import { FadeIn } from "@/components/motion/FadeIn";
import { Countdown } from "@/components/ui/Countdown";
import type { ChallengeDetail } from "@/lib/types/challenge";

export function FeaturedVault({ challenge }: { challenge: ChallengeDetail }) {
  return (
    <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
      <FadeIn>
        <p className="text-xs tracking-[0.2em] text-secondary uppercase">Featured challenge</p>
        <h2 className="mt-3 font-display text-3xl tracking-tight">{challenge.title}</h2>
      </FadeIn>
      <FadeIn delay={0.08}>
        <article className="mt-6 overflow-hidden rounded-3xl border border-primary/20 bg-base-200">
          <div className="grid gap-8 p-6 lg:grid-cols-[1.2fr_0.8fr] lg:p-8">
            <div>
              <div className="flex flex-wrap gap-2">
                <StatusBadge state={challenge.presentationState} />
                <DifficultyBadge difficulty={challenge.difficulty} />
              </div>
              <p className="mt-4 max-w-2xl text-muted">{challenge.description}</p>
              <Link
                href={`/challenges/${challenge.id}`}
                className="btn btn-primary mt-6"
              >
                View the Genesis Vault
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </div>
            <div className="rounded-2xl border border-base-300 bg-base-100 p-5">
              <PrizeAmount prize={challenge.prize} size="lg" />
              <div className="mt-6">
                <Countdown deadline={challenge.deadline} />
              </div>
            </div>
          </div>
        </article>
      </FadeIn>
    </section>
  );
}
