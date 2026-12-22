import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { FadeIn } from "@/components/motion/FadeIn";
import { VaultHeroVisual } from "@/features/home/VaultHeroVisual";

export function HeroSection() {
  return (
    <section className="relative overflow-hidden">
      <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[1.1fr_0.9fr] lg:py-20">
        <div>
          <FadeIn>
            <p className="text-xs tracking-[0.22em] text-primary uppercase">
              Competitive puzzle raids
            </p>
          </FadeIn>
          <FadeIn delay={0.05}>
            <h1 className="mt-4 font-display text-4xl leading-tight tracking-tight sm:text-5xl lg:text-6xl">
              Crack the Clues. Claim the Prize.
            </h1>
          </FadeIn>
          <FadeIn delay={0.1}>
            <p className="mt-5 max-w-xl text-base leading-7 text-muted sm:text-lg">
              ClueRaid is a competitive puzzle game. Creators publish challenges,
              players study the clues, and the first eligible solver competes for
              the posted reward. Connect a Devnet wallet, then browse demo
              fixtures separately from any on-chain records.
            </p>
          </FadeIn>
          <FadeIn delay={0.16} className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Link href="/challenges" className="btn btn-primary">
              Explore Challenges
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
            <Link href="/#how-it-works" className="btn btn-outline border-base-300">
              How It Works
            </Link>
          </FadeIn>
        </div>
        <VaultHeroVisual />
      </div>
    </section>
  );
}
