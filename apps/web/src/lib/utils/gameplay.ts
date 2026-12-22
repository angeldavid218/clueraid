import type { ChallengePresentationState } from "@/lib/types/challenge";

export function canSubmitAttempt(state: ChallengePresentationState): boolean {
  return state === "active" || state === "attempt_submitted";
}

export function showsFinalizedWinner(
  state: ChallengePresentationState,
): boolean {
  return state === "settled" || state === "claimed";
}

export function countdownLabel(state: ChallengePresentationState): string {
  if (state === "upcoming") {
    return "Opens in";
  }
  if (state === "awaiting_settlement") {
    return "Result window";
  }
  if (
    state === "settled" ||
    state === "claimed" ||
    state === "expired_refunded"
  ) {
    return "Schedule";
  }
  return "Time remaining";
}

export function countdownTarget(
  state: ChallengePresentationState,
  startsAt: string,
  deadline: string,
): string {
  return state === "upcoming" ? startsAt : deadline;
}

export function countdownExplanation(
  state: ChallengePresentationState,
): string {
  if (state === "upcoming") {
    return "The countdown shows when this challenge opens. Attempts stay closed until then.";
  }
  if (state === "awaiting_settlement") {
    return "The deadline has passed. No winner is shown until the public status is Settled or Claimed.";
  }
  if (
    state === "settled" ||
    state === "claimed" ||
    state === "expired_refunded"
  ) {
    return "This schedule is closed. The displayed date comes from the challenge deadline.";
  }
  return "The countdown shows the challenge deadline. A submitted attempt does not change the clock or reveal a result.";
}

export function unavailableAttemptReason(
  state: ChallengePresentationState,
): string | undefined {
  if (canSubmitAttempt(state)) {
    return undefined;
  }

  switch (state) {
    case "upcoming":
      return "Attempts open when this challenge starts. The countdown shows the scheduled opening.";
    case "awaiting_settlement":
      return "New attempts are closed after the deadline. No winner is shown yet.";
    case "settled":
      return "This challenge is settled. Attempts are closed.";
    case "claimed":
      return "This challenge is claimed. No further attempts are available.";
    case "expired_refunded":
      return "This challenge was refunded. Attempts are closed.";
    default:
      return "This challenge is not open for attempts.";
  }
}
