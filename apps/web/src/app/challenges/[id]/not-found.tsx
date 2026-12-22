import Link from "next/link";
import { Vault } from "lucide-react";

export default function ChallengeNotFound() {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center px-4 py-24 text-center">
      <Vault className="size-10 text-primary" aria-hidden="true" />
      <h1 className="mt-4 font-display text-3xl">Challenge not found</h1>
      <p className="mt-3 text-muted">
        That raid is not in the demo fixtures or the configured Devnet catalog.
        Check the challenge board or return home.
      </p>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <Link href="/challenges" className="btn btn-primary">
          Explore Challenges
        </Link>
        <Link href="/" className="btn btn-outline border-base-300">
          Back home
        </Link>
      </div>
    </div>
  );
}
