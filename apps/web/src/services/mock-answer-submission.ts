import type {
  AnswerSubmissionPort,
  AnswerSubmissionRequest,
  AnswerSubmissionResult,
} from "@/services/answer-submission-port";

function delay(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

export const mockAnswerSubmissionPort: AnswerSubmissionPort = {
  async submitAttempt(
    request: AnswerSubmissionRequest,
  ): Promise<AnswerSubmissionResult> {
    if (request.guess.trim().length === 0) {
      return {
        status: "rejected_empty",
        message: "Enter an answer before submitting.",
      };
    }

    await delay(700);

    return {
      status: "accepted_demo",
      message: "Attempt submitted — demo only.",
    };
  },
};

export const answerSubmissionPort: AnswerSubmissionPort =
  mockAnswerSubmissionPort;
