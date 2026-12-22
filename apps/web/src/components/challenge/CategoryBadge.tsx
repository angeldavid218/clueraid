import type { ChallengeCategory } from "@/lib/types/challenge";
import { CATEGORY_LABELS } from "@/lib/utils/labels";

export function CategoryBadge({ category }: { category: ChallengeCategory }) {
  return (
    <span className="inline-flex items-center rounded-full border border-base-content/10 bg-base-100 px-2.5 py-0.5 text-xs font-medium text-muted">
      {CATEGORY_LABELS[category]}
    </span>
  );
}
