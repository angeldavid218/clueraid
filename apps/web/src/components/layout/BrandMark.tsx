import Link from "next/link";
import { Vault } from "lucide-react";

export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      href="/"
      className="group inline-flex items-center gap-2.5 rounded-md"
      aria-label="ClueRaid home"
    >
      <span className="flex size-9 items-center justify-center rounded-lg border border-primary/30 bg-base-300 text-primary shadow-[0_0_0_1px_rgb(0_229_168_/_0.08)]">
        <Vault className="size-5" aria-hidden="true" />
      </span>
      <span className="flex flex-col leading-none">
        <span className="font-display text-lg font-semibold tracking-tight">
          ClueRaid
        </span>
        {compact ? null : (
          <span className="mt-1 hidden text-[11px] tracking-[0.16em] text-muted uppercase sm:block">
            Crack the clues
          </span>
        )}
      </span>
    </Link>
  );
}
