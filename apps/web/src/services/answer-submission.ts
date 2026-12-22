import type { ChallengeSource } from "@/lib/types/challenge";
import type { AnswerSubmissionPort } from "@/services/answer-submission-port";
import { magicBlockAnswerSubmissionPort } from "@/services/magicblock-answer-submission";
import { mockAnswerSubmissionPort } from "@/services/mock-answer-submission";

export function getAnswerSubmissionPort(
  source: ChallengeSource,
): AnswerSubmissionPort {
  return source === "devnet"
    ? magicBlockAnswerSubmissionPort
    : mockAnswerSubmissionPort;
}
