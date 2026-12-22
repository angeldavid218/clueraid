"use client";

import { AnimatePresence, motion } from "motion/react";
import { Lock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { TransactionNotice } from "@/components/solana/TransactionNotice";
import { useWalletActionContext } from "@/components/solana/useWalletActionContext";
import type { ChallengeSource } from "@/lib/types/challenge";
import { getAnswerSubmissionPort } from "@/services/answer-submission";

type AttemptState = "idle" | "invalid" | "submitting" | "submitted" | "blocked";

type AnswerAttemptFormProps = {
  challengeId: string;
  challengeOpen: boolean;
  source: ChallengeSource;
  closedReason?: string;
  onSubmitted?: () => void;
};

export function AnswerAttemptForm({
  challengeId,
  challengeOpen,
  source,
  closedReason,
  onSubmitted,
}: AnswerAttemptFormProps) {
  const [value, setValue] = useState("");
  const [state, setState] = useState<AttemptState>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [signature, setSignature] = useState<string | null>(null);
  const wallet = useWalletActionContext();
  const router = useRouter();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challengeOpen || state === "submitting") {
      return;
    }

    const guess = value;
    if (guess.trim().length === 0) {
      setState("invalid");
      return;
    }

    setState("submitting");
    const result = await getAnswerSubmissionPort(source).submitAttempt({
      challengeId,
      guess,
      wallet,
    });
    setValue("");
    setMessage(result.message);
    setSignature(result.signature ?? null);

    if (result.status === "rejected_empty") {
      setState("invalid");
      return;
    }

    if (result.status === "blocked_unavailable" || result.status === "failed") {
      setState("blocked");
      return;
    }

    setState("submitted");
    onSubmitted?.();
    router.refresh();
  }

  return (
    <section
      aria-labelledby="attempt-heading"
      className="rounded-2xl border border-primary/20 bg-base-200 p-5"
    >
      <div className="flex items-center gap-2">
        <Lock className="size-4 text-primary" aria-hidden="true" />
        <h2 id="attempt-heading" className="font-display text-xl">
          Submit an attempt
        </h2>
      </div>
      <p className="mt-2 text-sm text-muted">
        {source === "devnet"
          ? "Guesses are encoded locally and sent only to the MagicBlock TEE. The interface does not report a win or a miss."
          : "This form is a local prototype. It does not check a secret, send a transaction, or run private verification."}
      </p>

      {challengeOpen ? (
        <form className="mt-4 space-y-3" onSubmit={onSubmit} noValidate>
          <label className="block text-sm font-medium" htmlFor="answer-input">
            Your answer
          </label>
          <input
            id="answer-input"
            name="answer"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              if (state === "invalid" || state === "submitted") {
                setState("idle");
              }
            }}
            className="input w-full border-base-300 bg-base-100"
            placeholder="Enter a phrase"
            disabled={state === "submitting"}
            aria-invalid={state === "invalid"}
            aria-describedby="attempt-feedback"
          />
          <button
            type="submit"
            className="btn btn-primary w-full sm:w-auto"
            disabled={state === "submitting"}
          >
            {state === "submitting" ? "Submitting…" : "Submit attempt"}
          </button>
        </form>
      ) : (
        <p className="mt-4 rounded-xl border border-base-300 bg-base-100 px-3 py-3 text-sm text-muted">
          {closedReason ?? "This challenge is not open for attempts."}
        </p>
      )}

      <div id="attempt-feedback" className="mt-4 min-h-12" aria-live="polite">
        <AnimatePresence mode="wait">
          {state === "invalid" ? (
            <motion.p
              key="invalid"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="text-sm text-error"
            >
              Enter an answer before submitting.
            </motion.p>
          ) : null}
          {state === "submitting" ? (
            <motion.p
              key="submitting"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="text-sm text-muted"
            >
              {source === "devnet"
                ? "Waiting for wallet authorization and TEE confirmation…"
                : "Preparing a demo attempt…"}
            </motion.p>
          ) : null}
          {state === "blocked" ? (
            <motion.div
              key="blocked"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
            >
              <TransactionNotice
                status="Attempt not confirmed"
                message={
                  message ??
                  "The entered phrase was discarded. No verification result is shown."
                }
                signature={null}
              />
            </motion.div>
          ) : null}
          {state === "submitted" ? (
            <motion.div
              key="submitted"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
            >
              <TransactionNotice
                status={
                  source === "devnet"
                    ? "TEE transaction confirmed"
                    : "Attempt submitted — demo only."
                }
                message={
                  message ??
                  "The entered phrase was discarded. No winner is inferred from this submission."
                }
                signature={signature}
                layer="tee"
              />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </section>
  );
}
