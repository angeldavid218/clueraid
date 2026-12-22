import { ChallengeGridSkeleton } from "@/components/challenge/ChallengeCardSkeleton";

export default function ChallengesLoading() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <div className="skeleton h-4 w-24 bg-base-300" />
      <div className="skeleton mt-4 h-10 w-56 bg-base-300" />
      <div className="skeleton mt-3 h-4 w-full max-w-xl bg-base-300" />
      <div className="skeleton mt-6 h-24 w-full rounded-2xl bg-base-300" />
      <div className="mt-6">
        <ChallengeGridSkeleton />
      </div>
    </div>
  );
}
