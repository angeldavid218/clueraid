import type { ChallengePrize } from "@/lib/types/challenge";

export function formatPrize(prize: ChallengePrize): string {
  return `${prize.amount.toLocaleString("en-US")} ${prize.asset}`;
}

export function formatPrizeCaption(prize?: { simulated: boolean }): string {
  return prize?.simulated === false ? "Devnet test tokens" : "Simulated test tokens";
}

export function formatDeadline(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(iso));
}

export function formatPlayerCount(
  count: number,
  source: "demo" | "devnet" = "demo",
): string {
  if (source === "devnet") {
    return "Public Devnet record";
  }
  return `${count.toLocaleString("en-US")} mock players`;
}

export type RemainingTime = {
  ended: boolean;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
};

export function getRemainingTime(iso: string, nowMs: number): RemainingTime {
  const delta = new Date(iso).getTime() - nowMs;
  if (delta <= 0) {
    return { ended: true, days: 0, hours: 0, minutes: 0, seconds: 0 };
  }

  const totalSeconds = Math.floor(delta / 1000);
  return {
    ended: false,
    days: Math.floor(totalSeconds / 86_400),
    hours: Math.floor((totalSeconds % 86_400) / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
  };
}

export function formatRemaining(remaining: RemainingTime): string {
  if (remaining.ended) {
    return "Ended";
  }

  const parts = [
    remaining.days > 0 ? `${remaining.days}d` : null,
    `${remaining.hours.toString().padStart(2, "0")}h`,
    `${remaining.minutes.toString().padStart(2, "0")}m`,
    `${remaining.seconds.toString().padStart(2, "0")}s`,
  ].filter(Boolean);

  return parts.join(" ");
}
