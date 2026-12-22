"use client";

import { AnimatePresence, motion } from "motion/react";
import { ChevronDown, KeyRound } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import type { ChallengeClue } from "@/lib/types/challenge";

export function ClueList({ clues }: { clues: ChallengeClue[] }) {
  const [openId, setOpenId] = useState<string | null>(clues[0]?.id ?? null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    event.preventDefault();
    const offset = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = (index + offset + clues.length) % clues.length;
    buttonRefs.current[nextIndex]?.focus();
  }

  return (
    <ol className="space-y-3">
      {clues.map((clue, index) => {
        const open = openId === clue.id;
        const panelId = `${clue.id}-panel`;
        const buttonId = `${clue.id}-button`;
        return (
          <li key={clue.id} className="rounded-xl border border-base-300 bg-base-200">
            <button
              ref={(node) => {
                buttonRefs.current[index] = node;
              }}
              id={buttonId}
              type="button"
              className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
              aria-expanded={open}
              aria-controls={panelId}
              onClick={() => setOpenId(open ? null : clue.id)}
              onKeyDown={(event) => onKeyDown(event, index)}
            >
              <span className="flex items-center gap-3">
                <span className="flex size-8 items-center justify-center rounded-md border border-primary/25 bg-base-300 text-primary">
                  <KeyRound className="size-4" aria-hidden="true" />
                </span>
                <span>
                  <span className="block text-xs tracking-[0.16em] text-muted uppercase">
                    Clue {clue.order}
                  </span>
                  <span className="font-medium">{clue.title}</span>
                </span>
              </span>
              <ChevronDown
                className={`size-4 text-muted transition-transform ${open ? "rotate-180" : ""}`}
                aria-hidden="true"
              />
            </button>
            <AnimatePresence initial={false}>
              {open ? (
                <motion.div
                  id={panelId}
                  role="region"
                  aria-labelledby={buttonId}
                  key={`${clue.id}-body`}
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: "easeOut" }}
                >
                  <p className="max-w-prose border-t border-base-300 px-4 py-4 text-base leading-7 text-base-content/90">
                    {clue.body}
                  </p>
                </motion.div>
              ) : null}
            </AnimatePresence>
          </li>
        );
      })}
    </ol>
  );
}
