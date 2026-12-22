import Link from "next/link";
import { Vault } from "lucide-react";

export default function NotFound() {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center px-4 py-24 text-center">
      <Vault className="size-10 text-primary" aria-hidden="true" />
      <h1 className="mt-4 font-display text-3xl">Page not found</h1>
      <p className="mt-3 text-muted">
        This route is outside the current ClueRaid prototype.
      </p>
      <Link href="/" className="btn btn-primary mt-6">
        Return home
      </Link>
    </div>
  );
}
