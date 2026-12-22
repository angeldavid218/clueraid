export function ChallengeCardSkeleton() {
  return (
    <div
      className="rounded-2xl border border-base-300 bg-base-200 p-5"
      aria-hidden="true"
    >
      <div className="flex gap-2">
        <div className="skeleton h-5 w-16 rounded-full bg-base-300" />
        <div className="skeleton h-5 w-20 rounded-full bg-base-300" />
      </div>
      <div className="skeleton mt-5 h-7 w-3/4 bg-base-300" />
      <div className="skeleton mt-3 h-4 w-full bg-base-300" />
      <div className="skeleton mt-2 h-4 w-5/6 bg-base-300" />
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <div className="skeleton h-12 bg-base-300" />
        <div className="skeleton h-12 bg-base-300" />
      </div>
      <div className="skeleton mt-5 h-8 w-36 bg-base-300" />
    </div>
  );
}

export function ChallengeGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div
      className="grid gap-5 md:grid-cols-2 xl:grid-cols-3"
      role="status"
      aria-label="Loading challenges"
    >
      {Array.from({ length: count }, (_, index) => (
        <ChallengeCardSkeleton key={index} />
      ))}
    </div>
  );
}
