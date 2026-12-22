import { CategoryBadge } from "@/components/challenge/CategoryBadge";
import { DifficultyBadge } from "@/components/challenge/DifficultyBadge";
import { PrizeAmount } from "@/components/challenge/PrizeAmount";
import { SettlementPanel } from "@/components/challenge/SettlementPanel";
import { StatusBadge } from "@/components/challenge/StatusBadge";
import { ClueList } from "@/components/gameplay/ClueList";
import { PlaySessionPanel } from "@/components/gameplay/PlaySessionPanel";
import { FadeIn } from "@/components/motion/FadeIn";
import { Countdown } from "@/components/ui/Countdown";
import { MockDataBanner } from "@/components/ui/MockDataBanner";
import type { ChallengeDetail } from "@/lib/types/challenge";
import { formatDeadline, formatPlayerCount } from "@/lib/utils/format";
import {
  countdownExplanation,
  countdownLabel,
  countdownTarget,
  showsFinalizedWinner,
} from "@/lib/utils/gameplay";

export function ChallengePlayView({ challenge }: { challenge: ChallengeDetail }) {
  const showWinner =
    showsFinalizedWinner(challenge.presentationState) &&
    challenge.finalizedWinnerLabel !== null;

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <MockDataBanner
        message={
          challenge.source === "devnet"
            ? "This page reads the public Devnet Challenge account. Guesses go only to the MagicBlock TEE. Settlement uses confirmed on-chain state."
            : "Playable prototype only. This challenge is fictional, and the prize is a simulated test-token amount."
        }
      />

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(18rem,0.75fr)]">
        <FadeIn className="lg:col-start-1">
          <article>
            <div className="flex flex-wrap gap-2">
              <StatusBadge state={challenge.presentationState} />
              <DifficultyBadge difficulty={challenge.difficulty} />
              <CategoryBadge category={challenge.category} />
            </div>
            <h1 className="mt-4 font-display text-4xl tracking-tight sm:text-5xl">
              {challenge.title}
            </h1>
            <p className="mt-4 max-w-3xl text-base leading-7 text-muted">
              {challenge.description}
            </p>

            <section
              className="mt-6 rounded-2xl border border-secondary/20 bg-base-200 p-5 lg:hidden"
              aria-labelledby="mobile-prize-heading"
            >
              <h2 id="mobile-prize-heading" className="sr-only">
                Prize and schedule
              </h2>
              <PrizeAmount prize={challenge.prize} size="md" />
              <div className="mt-5">
                <Countdown
                  deadline={countdownTarget(
                    challenge.presentationState,
                    challenge.startsAt,
                    challenge.deadline,
                  )}
                  label={countdownLabel(challenge.presentationState)}
                  endedLabel={
                    challenge.presentationState === "upcoming" ? "Open" : "Ended"
                  }
                />
              </div>
              <p className="mt-3 text-sm leading-6 text-muted">
                {countdownExplanation(challenge.presentationState)}
              </p>
              <p className="mt-3 text-sm text-muted">
                {formatPlayerCount(challenge.playerCount, challenge.source)} · Opens{" "}
                {formatDeadline(challenge.startsAt)} UTC
              </p>
            </section>

            <section className="mt-8" aria-labelledby="clues-heading">
              <h2 id="clues-heading" className="font-display text-2xl">
                Clues
              </h2>
              <p className="mt-2 max-w-prose text-sm leading-6 text-muted">
                Expand each clue and work through the puzzle at your own pace.
                Use the arrow keys to move between clue buttons.
              </p>
              <div className="mt-4">
                <ClueList clues={challenge.clues} />
              </div>
            </section>

            <div className="mt-8">
              <PlaySessionPanel challenge={challenge} />
            </div>
          </article>
        </FadeIn>

        <FadeIn delay={0.08} className="lg:col-start-2 lg:row-start-1">
          <aside className="space-y-4 lg:sticky lg:top-24">
            <section className="hidden rounded-2xl border border-secondary/20 bg-base-200 p-5 lg:block">
              <PrizeAmount prize={challenge.prize} size="md" />
              <div className="mt-5">
                <Countdown
                  deadline={countdownTarget(
                    challenge.presentationState,
                    challenge.startsAt,
                    challenge.deadline,
                  )}
                  label={countdownLabel(challenge.presentationState)}
                  endedLabel={
                    challenge.presentationState === "upcoming" ? "Open" : "Ended"
                  }
                />
              </div>
              <p className="mt-3 text-sm leading-6 text-muted">
                {countdownExplanation(challenge.presentationState)}
              </p>
              <p className="mt-3 text-sm text-muted">
                {formatPlayerCount(challenge.playerCount, challenge.source)} · Opens{" "}
                {formatDeadline(challenge.startsAt)} UTC
              </p>
            </section>

            {showWinner ? (
              <section className="rounded-2xl border border-secondary/20 bg-base-200 p-5">
                <h2 className="font-display text-xl">Finalized result</h2>
                <p className="mt-2 text-sm text-muted">
                  {challenge.source === "devnet" ? "Public winner" : "Mock fixture winner"}: {challenge.finalizedWinnerLabel}
                </p>
                <p className="mt-2 text-xs text-muted">
                  This label is display data. It was not produced by checking a
                  submitted answer.
                </p>
              </section>
            ) : (
              <section className="rounded-2xl border border-base-300 bg-base-200 p-5">
                <h2 className="font-display text-xl">Result</h2>
                <p className="mt-2 text-sm leading-6 text-muted">
                  No winner is shown until the public presentation state is Settled
                  or Claimed.
                </p>
              </section>
            )}

            <SettlementPanel challenge={challenge} />

            <section className="rounded-2xl border border-base-300 bg-base-200 p-5">
              <h2 className="font-display text-xl">Reward notes</h2>
              <p className="mt-2 text-sm leading-6 text-muted">{challenge.rewardNote}</p>
            </section>

            <section className="rounded-2xl border border-base-300 bg-base-200 p-5">
              <h2 className="font-display text-xl">Challenge rules</h2>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-muted">
                {challenge.rules.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ul>
            </section>

            <section className="rounded-2xl border border-base-300 bg-base-200 p-5">
              <h2 className="font-display text-xl">Creator</h2>
              <p className="mt-2 font-mono text-sm text-muted">
                {challenge.creatorPlaceholder}
              </p>
              <p className="mt-2 text-xs text-muted">
                {challenge.creatorAddress
                  ? "Public creator address from the Challenge account."
                  : "Placeholder identity for the mock dataset. Not a wallet address."}
              </p>
            </section>
          </aside>
        </FadeIn>
      </div>
    </div>
  );
}
