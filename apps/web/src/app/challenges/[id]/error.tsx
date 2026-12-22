"use client";

import Link from "next/link";

export default function ChallengeDetailError({
  reset,
}: {
  reset: () => void;
}) {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center px-4 py-24 text-center">
      <h1 className="font-display text-3xl">Challenge could not be loaded</h1>
      <p className="mt-3 text-muted">
        The public Devnet read failed. This is not a missing challenge. Retry in
        a moment, or return to the challenge board.
      </p>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <button type="button" className="btn btn-primary" onClick={() => reset()}>
          Retry
        </button>
        <Link href="/challenges" className="btn btn-outline border-base-300">
          Explore Challenges
        </Link>
      </div>
    </div>
  );
}
