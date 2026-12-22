import { SearchX } from "lucide-react";

export function EmptyState({
  title,
  description,
  actionLabel = "Reset filters",
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="rounded-2xl border border-dashed border-base-300 bg-base-200 px-6 py-14 text-center">
      <SearchX className="mx-auto size-8 text-muted" aria-hidden="true" />
      <h2 className="mt-4 font-display text-2xl">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm text-muted">{description}</p>
      {onAction ? (
        <button
          type="button"
          onClick={onAction}
          className="btn btn-outline mt-6 border-primary/40 text-primary"
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
