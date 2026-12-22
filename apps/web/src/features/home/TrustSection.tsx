import { EyeOff, Landmark, ShieldCheck } from "lucide-react";
import { FadeIn } from "@/components/motion/FadeIn";

const POINTS = [
  {
    icon: EyeOff,
    title: "Confidential gameplay",
    body: "ClueRaid is designed so answers and losing guesses stay off the public game surface. This mock UI does not perform that private check.",
  },
  {
    icon: Landmark,
    title: "Solana-based rewards",
    body: "The production design uses Solana for public challenge state and prize custody. Displayed USDC amounts here are simulated test tokens.",
  },
  {
    icon: ShieldCheck,
    title: "Honest prototype boundary",
        body: "UI-4 connects a Devnet wallet. Creation, confidential guesses, and settlement stay disabled until a verified program supports them.",
  },
] as const;

export function TrustSection() {
  return (
    <section className="border-t border-base-300 bg-base-200/50">
      <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <FadeIn>
          <p className="text-xs tracking-[0.2em] text-primary uppercase">Trust and technology</p>
          <h2 className="mt-3 font-display text-3xl tracking-tight">
            Built for fair play, shown here as a prototype
          </h2>
        </FadeIn>
        <div className="mt-8 grid gap-4 md:grid-cols-3">
          {POINTS.map((point, index) => (
            <FadeIn key={point.title} delay={index * 0.06}>
              <article className="h-full rounded-2xl border border-base-300 bg-base-100 p-5">
                <point.icon className="size-5 text-primary" aria-hidden="true" />
                <h3 className="mt-4 font-display text-xl">{point.title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted">{point.body}</p>
              </article>
            </FadeIn>
          ))}
        </div>
      </div>
    </section>
  );
}
