import Link from "next/link";

const RULES = [
  {
    title: "Publish clues that can be solved from the page",
    body: "Every clue should be readable without hidden files, private messages, or off-site logins. A player should be able to study the public text and reason toward the answer.",
  },
  {
    title: "Keep the answer out of the public draft",
    body: "Do not place the secret phrase in the title, description, clue text, or URL. In this prototype the answer stays in the local form and is discarded after the demo confirmation.",
  },
  {
    title: "Choose a future expiration",
    body: "The mock expiration should be later than the moment you review the draft. The date is display-only. It does not start a vault clock or a refund window.",
  },
  {
    title: "Treat the prize as fictional",
    body: "Token selection and prize amounts are simulated test-token values. Confirming a draft does not fund a vault, create a token account, or move funds.",
  },
  {
    title: "Sealing is not available yet",
    body: "The creator flow does not seal, hash, or verify the answer. A later protocol may add that step behind a service boundary. Until then, do not describe a draft as privately sealed.",
  },
] as const;

export function CreatorRules() {
  return (
    <div className="space-y-6">
      <ol className="space-y-4">
        {RULES.map((rule, index) => (
          <li
            key={rule.title}
            className="rounded-2xl border border-base-300 bg-base-200 p-5"
          >
            <p className="text-xs tracking-[0.16em] text-primary uppercase">
              Rule {index + 1}
            </p>
            <h2 className="mt-2 font-display text-2xl">{rule.title}</h2>
            <p className="mt-2 max-w-3xl text-sm leading-7 text-muted">
              {rule.body}
            </p>
          </li>
        ))}
      </ol>

      <div className="flex flex-col gap-3 sm:flex-row">
        <Link href="/create" className="btn btn-primary">
          Start a mock draft
        </Link>
        <Link href="/challenges" className="btn btn-outline border-base-300">
          Browse challenges
        </Link>
      </div>
    </div>
  );
}
