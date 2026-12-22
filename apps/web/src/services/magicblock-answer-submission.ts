import { getSolanaConfig } from "@/lib/solana/config";
import type {
  AnswerSubmissionPort,
  AnswerSubmissionRequest,
  AnswerSubmissionResult,
} from "@/services/answer-submission-port";
import { submitPrivateGuess } from "@/services/onchain-game";

export const magicBlockAnswerSubmissionPort: AnswerSubmissionPort = {
  async submitAttempt(
    request: AnswerSubmissionRequest,
  ): Promise<AnswerSubmissionResult> {
    if (request.guess.trim().length === 0) {
      return {
        status: "rejected_empty",
        message: "Enter an answer before submitting.",
      };
    }

    const config = getSolanaConfig();
    if (!config.writes.guess) {
      return {
        status: "blocked_unavailable",
        message:
          "Confidential guess submission is unavailable. The phrase was discarded.",
      };
    }

    return submitPrivateGuess({
      wallet: request.wallet ?? null,
      challengeId: request.challengeId,
      guess: request.guess,
    });
  },
};
