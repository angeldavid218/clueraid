import { Compass, KeyRound, Trophy } from "lucide-react";
import { FadeIn } from "@/components/motion/FadeIn";

const STEPS = [
  {
    icon: Compass,
    title: "Choose a challenge",
    body: "Browse live and upcoming raids, compare difficulty, and open the puzzle that fits your pace.",
  },
  {
    icon: KeyRound,
    title: "Solve the clues",
    body: "Read the public clues, test your reasoning, and submit an attempt when you think you have the answer.",
  },
  {
    icon: Trophy,
    title: "Compete for the reward",
    body: "In the future live game, the first eligible correct solver would claim the prize. This preview only demonstrates the flow.",
  },
] as const;

export function HowItWorks() {
  return (
    <section id="how-it-works" className="scroll-mt-24 border-y border-base-300 bg-base-200/60">
      <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <FadeIn>
          <p className="text-xs tracking-[0.2em] text-primary uppercase">How it works</p>
          <h2 className="mt-3 font-display text-3xl tracking-tight">Three steps. No wallet required.</h2>
          <p className="mt-3 max-w-2xl text-muted">
            The game is a race of observation and deduction. You do not need
            blockchain knowledge to understand the loop.
          </p>
        </FadeIn>
        <div className="mt-8 grid gap-4 md:grid-cols-3">
          {STEPS.map((step, index) => (
            <FadeIn key={step.title} delay={index * 0.06}>
              <article className="h-full rounded-2xl border border-base-300 bg-base-100 p-5">
                <div className="flex items-center justify-between">
                  <step.icon className="size-5 text-primary" aria-hidden="true" />
                  <span className="font-display text-sm text-secondary">0{index + 1}</span>
                </div>
                <h3 className="mt-4 font-display text-xl">{step.title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted">{step.body}</p>
              </article>
            </FadeIn>
          ))}
        </div>
      </div>
    </section>
  );
}
