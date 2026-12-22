export default function CreateLoading() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6" role="status" aria-label="Loading creator">
      <div className="skeleton h-4 w-24 bg-base-300" />
      <div className="skeleton mt-4 h-10 w-72 bg-base-300" />
      <div className="mt-6 grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <div className="skeleton h-56 rounded-2xl bg-base-300" />
        <div className="skeleton h-96 rounded-3xl bg-base-300" />
      </div>
    </div>
  );
}
