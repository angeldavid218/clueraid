import type { ChallengePresentationState } from "@/lib/types/challenge";
import { PRESENTATION_LABELS } from "@/lib/utils/labels";
import { cn } from "@/lib/utils/cn";

const STATE_CLASS: Record<ChallengePresentationState, string> = {
  upcoming: "border-accent/30 bg-accent/10 text-accent",
  active: "border-primary/30 bg-primary/10 text-primary",
  attempt_submitted: "border-primary/30 bg-primary/10 text-primary",
  awaiting_settlement: "border-warning/30 bg-warning/10 text-warning",
  settled: "border-secondary/30 bg-secondary/10 text-secondary",
  claimed: "border-secondary/30 bg-secondary/10 text-secondary",
  expired_refunded: "border-base-content/15 bg-base-300 text-muted",
};

export function StatusBadge({
  state,
}: {
  state: ChallengePresentationState;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide uppercase",
        STATE_CLASS[state],
      )}
    >
      {PRESENTATION_LABELS[state]}
    </span>
  );
}
