import type { WalletActionContext } from "@/services/wallet-context";

export type AnswerSubmissionRequest = {
  challengeId: string;
  guess: string;
  wallet?: WalletActionContext | null;
};

export type AnswerSubmissionStatus =
  | "accepted_demo"
  | "accepted_for_processing"
  | "rejected_empty"
  | "blocked_unavailable"
  | "failed";

export type AnswerSubmissionResult = {
  status: AnswerSubmissionStatus;
  message: string;
  signature?: string | null;
};

export type AnswerSubmissionPort = {
  submitAttempt: (
    request: AnswerSubmissionRequest,
  ) => Promise<AnswerSubmissionResult>;
};
