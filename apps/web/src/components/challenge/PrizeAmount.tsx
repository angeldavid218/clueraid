import type { ChallengePrize } from "@/lib/types/challenge";
import { formatPrize, formatPrizeCaption } from "@/lib/utils/format";
import { cn } from "@/lib/utils/cn";

export function PrizeAmount({
  prize,
  size = "md",
}: {
  prize: ChallengePrize;
  size?: "sm" | "md" | "lg";
}) {
  return (
    <div>
      <p
        className={cn(
          "font-display font-semibold text-secondary",
          size === "sm" && "text-lg",
          size === "md" && "text-2xl",
          size === "lg" && "text-4xl sm:text-5xl",
        )}
      >
        {formatPrize(prize)}
      </p>
      <p className="mt-1 whitespace-nowrap text-xs tracking-wide text-muted uppercase">
        {formatPrizeCaption(prize)}
      </p>
    </div>
  );
}
