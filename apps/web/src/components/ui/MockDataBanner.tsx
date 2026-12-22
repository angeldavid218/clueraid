import { CircleAlert } from "lucide-react";

export function MockDataBanner({
  message = "Mock data only. Challenges, prizes, and player counts are fictional.",
}: {
  message?: string;
}) {
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-xl border border-secondary/25 bg-secondary/10 px-3 py-2.5 text-sm text-secondary"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p>{message}</p>
    </div>
  );
}
