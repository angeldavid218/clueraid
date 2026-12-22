"use client";

import { AnimatePresence, motion } from "motion/react";
import { Check, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useRef, useState, type FormEvent } from "react";
import { CategoryBadge } from "@/components/challenge/CategoryBadge";
import { DifficultyBadge } from "@/components/challenge/DifficultyBadge";
import { PrizeAmount } from "@/components/challenge/PrizeAmount";
import { TransactionNotice } from "@/components/solana/TransactionNotice";
import { useWalletActionContext } from "@/components/solana/useWalletActionContext";
import { useWalletSession } from "@/components/solana/useWalletSession";
import { getSolanaConfig } from "@/lib/solana/config";
import type {
  ChallengeCategory,
  ChallengeDifficulty,
} from "@/lib/types/challenge";
import { CATEGORY_LABELS, DIFFICULTY_LABELS } from "@/lib/utils/labels";
import {
  createChallengePort,
  type CreateChallengeResult,
} from "@/services/create-challenge-port";

const STEPS = [
  { id: 1, label: "Information" },
  { id: 2, label: "Secret answer" },
  { id: 3, label: "Prize" },
  { id: 4, label: "Review" },
] as const;

type ClueDraft = {
  id: string;
  title: string;
  body: string;
};

type WizardState = {
  title: string;
  description: string;
  category: ChallengeCategory | "";
  difficulty: ChallengeDifficulty | "";
  clues: ClueDraft[];
  answer: string;
  mint: string;
  clueUri: string;
  amount: string;
  expiresAt: string;
};

const INITIAL_STATE: WizardState = {
  title: "",
  description: "",
  category: "",
  difficulty: "",
  clues: [{ id: "clue-1", title: "", body: "" }],
  answer: "",
  mint: getSolanaConfig().prizeMint,
  clueUri: "",
  amount: "",
  expiresAt: "",
};

function nextClueId(clues: ClueDraft[]) {
  return `clue-${clues.length + 1}-${clues.map((clue) => clue.id).join("-").length}`;
}

function readNowMs() {
  return Date.now();
}

function validateStep(form: WizardState, target: number, nowMs: number): string[] {
  const nextErrors: string[] = [];
  if (target === 1) {
    if (form.title.trim().length < 3) {
      nextErrors.push("Enter a challenge title with at least 3 characters.");
    }
    if (!form.category) {
      nextErrors.push("Choose a category.");
    }
    if (!form.difficulty) {
      nextErrors.push("Choose a difficulty.");
    }
  }
  if (target === 2 && form.answer.trim().length < 3) {
    nextErrors.push("Enter a secret answer with at least 3 characters.");
  }
  if (target === 3) {
    const amount = Number(form.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      nextErrors.push("Enter a prize amount greater than zero.");
    }
    if (!form.expiresAt) {
      nextErrors.push("Choose an expiration date.");
    } else if (new Date(form.expiresAt).getTime() <= nowMs) {
      nextErrors.push("Expiration must be in the future.");
    }
    if (form.mint.trim().length < 32) {
      nextErrors.push("Enter the SPL prize mint address.");
    }
    if (form.clueUri.trim().length === 0) {
      nextErrors.push("Enter a public clue URI or short public clue reference.");
    }
  }
  return nextErrors;
}

export function CreateChallengeWizard() {
  const [step, setStep] = useState(1);
  const [form, setForm] = useState<WizardState>(INITIAL_STATE);
  const [errors, setErrors] = useState<string[]>([]);
  const [published, setPublished] = useState(false);
  const [publishResult, setPublishResult] = useState<CreateChallengeResult | null>(
    null,
  );
  const [publishing, setPublishing] = useState(false);
  const [resumeChallengeId, setResumeChallengeId] = useState<string | null>(null);
  const errorSummaryRef = useRef<HTMLDivElement>(null);
  const wallet = useWalletActionContext();
  const { address } = useWalletSession();

  function presentErrors(nextErrors: string[]) {
    setErrors(nextErrors);
    if (nextErrors.length > 0) {
      requestAnimationFrame(() => errorSummaryRef.current?.focus());
    }
  }

  const prizePreview = useMemo(() => {
    const amount = Number(form.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return null;
    }
    return { amount, asset: "TEST" as const, simulated: false };
  }, [form.amount]);

  function update<K extends keyof WizardState>(key: K, value: WizardState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function goToStep(target: number, nowMs: number) {
    if (target === step) {
      return;
    }
    if (target > step) {
      const stepErrors = Array.from({ length: target - 1 }, (_, index) =>
        validateStep(form, index + 1, nowMs),
      ).flat();
      if (stepErrors.length > 0) {
        presentErrors(stepErrors);
        return;
      }
    }
    setErrors([]);
    setStep(target);
  }

  function onContinue(event: FormEvent) {
    event.preventDefault();
    const stepErrors = validateStep(form, step, readNowMs());
    if (stepErrors.length > 0) {
      presentErrors(stepErrors);
      return;
    }
    setErrors([]);
    setStep((current) => Math.min(4, current + 1));
  }

  async function onPublish() {
    const nowMs = readNowMs();
    const allErrors = [1, 2, 3].flatMap((value) =>
      validateStep(form, value, nowMs),
    );
    if (allErrors.length > 0) {
      presentErrors(allErrors);
      return;
    }
    if (!form.category || !form.difficulty) {
      presentErrors(["Choose a category and difficulty before publishing."]);
      return;
    }

    setPublishing(true);
    const result = await createChallengePort.createChallenge(
      {
        title: form.title,
        description: form.description,
        category: form.category,
        difficulty: form.difficulty,
        clues: form.clues.map((clue) => ({ title: clue.title, body: clue.body })),
        amount: Number(form.amount),
        amountUi: form.amount,
        expiresAt: form.expiresAt,
        mint: form.mint.trim(),
        clueUri: form.clueUri.trim(),
      },
      form.answer,
      wallet,
      resumeChallengeId,
    );
    if (result.status === "confirmed") {
      setForm((current) => ({ ...current, answer: "" }));
    }
    if (result.challengeId) {
      setResumeChallengeId(result.challengeId);
    }
    setPublishResult(result);
    setPublishing(false);
    setPublished(true);
  }

  if (published && publishResult) {
    const confirmed = publishResult.status === "confirmed";
    const recoverable = publishResult.status === "funded_unsealed";
    return (
      <section className="rounded-3xl border border-primary/25 bg-base-200 p-6 sm:p-8">
        <p className="text-xs tracking-[0.2em] text-primary uppercase">
          {confirmed
            ? "Publication confirmed"
            : recoverable
              ? "Funding confirmed, sealing incomplete"
              : "Publication incomplete"}
        </p>
        <h2 className="mt-3 font-display text-3xl">
          {confirmed
            ? "Challenge funded and privately sealed"
            : recoverable
              ? "Vault funded. Private seal still required."
              : "Challenge was not fully published"}
        </h2>
        <div className="mt-4">
          <TransactionNotice
            status={publishResult.status}
            message={publishResult.message}
            signature={publishResult.signature}
            layer="l1"
          />
        </div>
        {publishResult.challengeId ? (
          <p className="mt-4 text-sm">
            Challenge id {publishResult.challengeId}.{" "}
            <Link
              className="text-primary hover:underline"
              href={`/challenges/${publishResult.challengeId}`}
            >
              Open challenge
            </Link>
          </p>
        ) : null}
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          {recoverable ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={publishing}
              onClick={() => {
                setPublished(false);
                setStep(2);
              }}
            >
              Retry private seal
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-outline border-base-300"
            onClick={() => {
              setPublished(false);
              setPublishResult(null);
              setResumeChallengeId(null);
              setStep(1);
              setForm(INITIAL_STATE);
              setErrors([]);
            }}
          >
            Start another draft
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <nav aria-label="Creation steps" className="rounded-2xl border border-base-300 bg-base-200 p-4">
        <ol className="space-y-2">
          {STEPS.map((item) => {
            const current = item.id === step;
            const complete = item.id < step;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => goToStep(item.id, readNowMs())}
                  className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm ${
                    current
                      ? "bg-base-300 text-primary"
                      : "text-muted hover:bg-base-300/70 hover:text-base-content"
                  }`}
                  aria-current={current ? "step" : undefined}
                >
                  <span className="flex size-7 items-center justify-center rounded-full border border-base-content/15">
                    {complete ? <Check className="size-3.5" aria-hidden="true" /> : item.id}
                  </span>
                  {item.label}
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      <section className="rounded-3xl border border-base-300 bg-base-200 p-5 sm:p-7">
        <AnimatePresence mode="wait">
          <motion.div
            key={step}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
          >
            {step === 1 ? (
              <form className="space-y-4" onSubmit={onContinue} noValidate>
                <h2 className="font-display text-2xl">Challenge information</h2>
                <label className="block">
                  <span className="mb-1.5 block text-sm">Title</span>
                  <input
                    className="input w-full border-base-300 bg-base-100"
                    value={form.title}
                    onChange={(event) => update("title", event.target.value)}
                    autoComplete="off"
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-sm">Description</span>
                  <textarea
                    className="textarea min-h-28 w-full border-base-300 bg-base-100"
                    value={form.description}
                    onChange={(event) => update("description", event.target.value)}
                  />
                </label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1.5 block text-sm">Category</span>
                    <select
                      className="select w-full border-base-300 bg-base-100"
                      value={form.category}
                      onChange={(event) =>
                        update("category", event.target.value as ChallengeCategory | "")
                      }
                    >
                      <option value="">Select category</option>
                      {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-sm">Difficulty</span>
                    <select
                      className="select w-full border-base-300 bg-base-100"
                      value={form.difficulty}
                      onChange={(event) =>
                        update(
                          "difficulty",
                          event.target.value as ChallengeDifficulty | "",
                        )
                      }
                    >
                      <option value="">Select difficulty</option>
                      {Object.entries(DIFFICULTY_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <fieldset className="space-y-3">
                  <legend className="text-sm font-medium">Public clues</legend>
                  {form.clues.map((clue, index) => (
                    <div
                      key={clue.id}
                      className="rounded-xl border border-base-300 bg-base-100 p-3"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-xs tracking-wide text-muted uppercase">
                          Clue {index + 1}
                        </p>
                        {form.clues.length > 1 ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() =>
                              update(
                                "clues",
                                form.clues.filter((item) => item.id !== clue.id),
                              )
                            }
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                            Remove
                          </button>
                        ) : null}
                      </div>
                      <input
                        className="input mt-2 w-full border-base-300 bg-base-200"
                        placeholder="Clue title"
                        value={clue.title}
                        onChange={(event) =>
                          update(
                            "clues",
                            form.clues.map((item) =>
                              item.id === clue.id
                                ? { ...item, title: event.target.value }
                                : item,
                            ),
                          )
                        }
                      />
                      <textarea
                        className="textarea mt-2 min-h-20 w-full border-base-300 bg-base-200"
                        placeholder="Public clue text"
                        value={clue.body}
                        onChange={(event) =>
                          update(
                            "clues",
                            form.clues.map((item) =>
                              item.id === clue.id
                                ? { ...item, body: event.target.value }
                                : item,
                            ),
                          )
                        }
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    className="btn btn-outline border-base-300"
                    onClick={() =>
                      update("clues", [
                        ...form.clues,
                        { id: nextClueId(form.clues), title: "", body: "" },
                      ])
                    }
                  >
                    <Plus className="size-4" aria-hidden="true" />
                    Add clue
                  </button>
                </fieldset>
                <StepActions
                  step={step}
                  onBack={() => goToStep(step - 1, readNowMs())}
                />
              </form>
            ) : null}

            {step === 2 ? (
              <form className="space-y-4" onSubmit={onContinue} noValidate>
                <h2 className="font-display text-2xl">Secret answer</h2>
                <p className="text-sm leading-6 text-muted">
                  Keep the answer in this form only. It is not sealed, verified,
                  stored, logged, or placed in the URL. Refreshing the page
                  discards it.
                </p>
                <label className="block">
                  <span className="mb-1.5 block text-sm">Answer</span>
                  <input
                    className="input w-full border-base-300 bg-base-100"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={form.answer}
                    onChange={(event) => update("answer", event.target.value)}
                  />
                </label>
                <StepActions
                  step={step}
                  onBack={() => goToStep(step - 1, readNowMs())}
                />
              </form>
            ) : null}

            {step === 3 ? (
              <form className="space-y-4" onSubmit={onContinue} noValidate>
                <h2 className="font-display text-2xl">Prize configuration</h2>
                <p className="text-sm leading-6 text-muted">
                  The prize mint must be a classic SPL token. Amounts are
                  converted with the mint decimals before funding.
                </p>
                <label className="block">
                  <span className="mb-1.5 block text-sm">Prize mint</span>
                  <input
                    className="input w-full border-base-300 bg-base-100 font-mono text-sm"
                    value={form.mint}
                    onChange={(event) => update("mint", event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-sm">Public clue URI</span>
                  <input
                    className="input w-full border-base-300 bg-base-100"
                    value={form.clueUri}
                    onChange={(event) => update("clueUri", event.target.value)}
                    autoComplete="off"
                    maxLength={128}
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-sm">Prize amount</span>
                  <input
                    className="input w-full border-base-300 bg-base-100"
                    inputMode="decimal"
                    value={form.amount}
                    onChange={(event) => update("amount", event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-sm">Expiration</span>
                  <input
                    className="input w-full border-base-300 bg-base-100"
                    type="datetime-local"
                    value={form.expiresAt}
                    onChange={(event) => update("expiresAt", event.target.value)}
                  />
                </label>
                <StepActions
                  step={step}
                  onBack={() => goToStep(step - 1, readNowMs())}
                />
              </form>
            ) : null}

            {step === 4 ? (
              <div className="space-y-5">
                <h2 className="font-display text-2xl">Review</h2>
                <p className="text-sm text-muted">
                  Confirm the public challenge details. The secret answer stays
                  hidden, is sealed only on the TEE after funding, and is not
                  placed in the L1 create transaction.
                </p>
                <p className="text-sm text-muted">
                  Wallet: {address ?? "not connected"}
                </p>
                <div className="rounded-2xl border border-base-300 bg-base-100 p-4">
                  <div className="flex flex-wrap gap-2">
                    {form.category ? <CategoryBadge category={form.category} /> : null}
                    {form.difficulty ? (
                      <DifficultyBadge difficulty={form.difficulty} />
                    ) : null}
                  </div>
                  <h3 className="mt-3 font-display text-2xl">{form.title}</h3>
                  <p className="mt-2 text-sm leading-6 text-muted">{form.description}</p>
                  <ol className="mt-4 space-y-2">
                    {form.clues.map((clue, index) => (
                      <li key={clue.id} className="text-sm">
                        <span className="text-muted">Clue {index + 1}: </span>
                        {clue.title} — {clue.body}
                      </li>
                    ))}
                  </ol>
                  <p className="mt-4 text-sm text-muted">
                    Secret answer: captured locally and hidden on this review.
                  </p>
                  {prizePreview ? (
                    <div className="mt-4">
                      <PrizeAmount prize={prizePreview} size="sm" />
                    </div>
                  ) : null}
                  <p className="mt-3 text-sm text-muted">
                    Mint: {form.mint}
                  </p>
                  <p className="mt-1 text-sm text-muted">
                    Public clue URI: {form.clueUri || "Not set"}
                  </p>
                  <p className="mt-1 text-sm text-muted">
                    Expiration: {form.expiresAt || "Not set"}
                  </p>
                </div>
                <div className="flex flex-col gap-3 sm:flex-row">
                  <button
                    type="button"
                    className="btn btn-outline border-base-300"
                    onClick={() => goToStep(3, readNowMs())}
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={publishing}
                    onClick={() => {
                      void onPublish();
                    }}
                  >
                    {publishing
                      ? "Waiting for wallet and confirmation…"
                      : resumeChallengeId
                        ? "Retry private seal"
                        : "Fund and seal challenge"}
                  </button>
                </div>
              </div>
            ) : null}
          </motion.div>
        </AnimatePresence>

        {errors.length > 0 ? (
          <div
            ref={errorSummaryRef}
            className="mt-5 rounded-xl border border-error/30 bg-error/10 px-3 py-3 text-sm text-error"
            role="alert"
            tabIndex={-1}
          >
            <p className="font-medium">Fix the draft before continuing.</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function StepActions({
  step,
  onBack,
}: {
  step: number;
  onBack: () => void;
}) {
  return (
    <div className="flex flex-col gap-3 pt-2 sm:flex-row">
      {step > 1 ? (
        <button
          type="button"
          className="btn btn-outline border-base-300"
          onClick={onBack}
        >
          Back
        </button>
      ) : null}
      <button type="submit" className="btn btn-primary">
        Continue
      </button>
    </div>
  );
}
