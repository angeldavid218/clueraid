export default function ChallengeDetailLoading() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6" role="status" aria-label="Loading challenge">
      <div className="skeleton h-10 w-full rounded-xl bg-base-300" />
      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(18rem,0.75fr)]">
        <div>
          <div className="skeleton h-6 w-40 bg-base-300" />
          <div className="skeleton mt-4 h-12 w-3/4 bg-base-300" />
          <div className="skeleton mt-4 h-24 w-full bg-base-300" />
          <div className="skeleton mt-8 h-40 w-full rounded-2xl bg-base-300" />
        </div>
        <div className="skeleton h-72 rounded-2xl bg-base-300" />
      </div>
    </div>
  );
}
