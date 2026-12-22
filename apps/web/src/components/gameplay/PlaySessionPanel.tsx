"use client";

import { useState } from "react";
import { AnswerAttemptForm } from "@/components/gameplay/AnswerAttemptForm";
import { StatusBadge } from "@/components/challenge/StatusBadge";
import type { ChallengeDetail } from "@/lib/types/challenge";
import {
  canSubmitAttempt,
  unavailableAttemptReason,
} from "@/lib/utils/gameplay";
import { PRESENTATION_LABELS, PRESENTATION_SUMMARIES } from "@/lib/utils/labels";

type SessionAttempt = {
  id: string;
  submittedAt: string;
};

function formatAttemptTime(iso: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeStyle: "medium",
  }).format(new Date(iso));
}

export function PlaySessionPanel({ challenge }: { challenge: ChallengeDetail }) {
  const [attempts, setAttempts] = useState<SessionAttempt[]>([]);
  const displayState =
    attempts.length > 0 ? "attempt_submitted" : challenge.presentationState;
  const open = canSubmitAttempt(challenge.presentationState);

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-base-300 bg-base-200 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge state={displayState} />
          <p className="text-xs tracking-[0.16em] text-muted uppercase">
            Client presentation state
          </p>
        </div>
        <p className="mt-3 text-sm leading-6 text-muted">
          {PRESENTATION_SUMMARIES[displayState]}
        </p>
        <p className="mt-2 text-xs text-muted">
          Display state: {PRESENTATION_LABELS[displayState]}. This is not an
          Anchor account status.
        </p>
      </section>

      {attempts.length > 0 ? (
        <section
          className="rounded-2xl border border-base-300 bg-base-200 p-5"
          aria-labelledby="session-history-heading"
        >
          <h2 id="session-history-heading" className="font-display text-xl">
            Session attempts
          </h2>
          <p className="mt-2 text-sm leading-6 text-muted">
            {attempts.length} demo attempt{attempts.length === 1 ? "" : "s"}{" "}
            recorded in this browser session. Each phrase was discarded and is
            not listed here.
          </p>
          <ol className="mt-3 space-y-2">
            {attempts.map((attempt, index) => (
              <li
                key={attempt.id}
                className="rounded-xl border border-base-300 bg-base-100 px-3 py-2 text-sm text-muted"
              >
                Demo attempt {index + 1}
                <span className="text-base-content">
                  {" "}
                  · {formatAttemptTime(attempt.submittedAt)}
                </span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <AnswerAttemptForm
        challengeId={challenge.id}
        challengeOpen={open}
        source={challenge.source}
        closedReason={unavailableAttemptReason(challenge.presentationState)}
        onSubmitted={() =>
          setAttempts((current) => [
            ...current,
            {
              id: `attempt-${current.length + 1}`,
              submittedAt: new Date().toISOString(),
            },
          ])
        }
      />
    </div>
  );
}
