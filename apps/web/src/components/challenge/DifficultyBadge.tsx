import type { ChallengeDifficulty } from "@/lib/types/challenge";
import { DIFFICULTY_LABELS } from "@/lib/utils/labels";

export function DifficultyBadge({
  difficulty,
}: {
  difficulty: ChallengeDifficulty;
}) {
  return (
    <span className="inline-flex items-center rounded-full border border-base-content/10 bg-base-300 px-2.5 py-0.5 text-xs font-medium text-base-content/80">
      {DIFFICULTY_LABELS[difficulty]}
    </span>
  );
}
