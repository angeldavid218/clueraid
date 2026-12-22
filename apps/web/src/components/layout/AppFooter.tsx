import Link from "next/link";
import { Shield } from "lucide-react";

export function AppFooter() {
  return (
    <footer className="mt-auto border-t border-base-300 bg-base-200">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 md:flex-row md:items-start md:justify-between">
        <div className="max-w-md">
          <p className="font-display text-lg font-semibold">ClueRaid</p>
          <p className="mt-2 text-sm text-muted">
            Crack the Clues. Claim the Prize. M11 connects a Devnet wallet to
            the verified M10 program. Demo fixtures stay separate from on-chain
            records.
          </p>
        </div>
        <div className="flex flex-col gap-2 text-sm">
          <Link href="/challenges" className="text-muted hover:text-primary">
            Explore Challenges
          </Link>
          <Link href="/create" className="text-muted hover:text-primary">
            Create Challenge
          </Link>
          <Link href="/create/rules" className="text-muted hover:text-primary">
            Creator rules
          </Link>
          <Link href="/#how-it-works" className="text-muted hover:text-primary">
            How It Works
          </Link>
        </div>
        <div className="flex max-w-xs items-start gap-2 text-sm text-muted">
          <Shield className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <p>
            Designed around confidential gameplay and Solana-based rewards.
            Guesses and answers stay on the MagicBlock TEE path. Secrets never
            enter public transactions.
          </p>
        </div>
      </div>
    </footer>
  );
}
