"use client";

import { useSyncExternalStore } from "react";
import {
  formatDeadline,
  formatRemaining,
  getRemainingTime,
} from "@/lib/utils/format";

type CountdownProps = {
  deadline: string;
  label?: string;
  endedLabel?: string;
};

let currentNow: number | null = null;
const listeners = new Set<() => void>();
let intervalId: number | null = null;

function emit() {
  currentNow = Date.now();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  currentNow = Date.now();
  if (intervalId === null) {
    intervalId = window.setInterval(emit, 1000);
  }
  queueMicrotask(listener);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
  };
}

function getSnapshot() {
  return currentNow;
}

function getServerSnapshot() {
  return null;
}

export function Countdown({
  deadline,
  label = "Time remaining",
  endedLabel = "Ended",
}: CountdownProps) {
  const now = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const remaining = now === null ? null : getRemainingTime(deadline, now);

  const display =
    remaining === null
      ? formatDeadline(deadline)
      : remaining.ended
        ? endedLabel
        : formatRemaining(remaining);

  return (
    <div>
      <p className="text-xs tracking-[0.14em] text-muted uppercase">{label}</p>
      <time
        dateTime={deadline}
        className="mt-1 block font-display text-lg text-base-content"
      >
        {display}
      </time>
      <p className="mt-1 text-xs text-muted">{formatDeadline(deadline)} UTC</p>
    </div>
  );
}
