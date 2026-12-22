import type { Metadata } from "next";
import { MockDataBanner } from "@/components/ui/MockDataBanner";
import { CreatorRules } from "@/features/create/CreatorRules";

export const metadata: Metadata = {
  title: "Creator rules",
  description:
    "Guidance for drafting a fictional ClueRaid challenge. Sealing and funding remain simulated.",
};

export default function CreatorRulesPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <p className="text-xs tracking-[0.2em] text-primary uppercase">Creator</p>
      <h1 className="mt-3 font-display text-4xl tracking-tight">Creator rules</h1>
      <p className="mt-3 max-w-2xl text-muted">
        Use these guidelines while drafting a mock challenge. They describe
        public clue quality, expiration, and the current prototype limits.
      </p>
      <div className="mt-5">
        <MockDataBanner message="Creator rules are guidance only. No answer is sealed, and no prize is funded." />
      </div>
      <div className="mt-6">
        <CreatorRules />
      </div>
    </div>
  );
}
