import { getAddressDecoder } from "@solana/kit";
import { bytesEqual, isZeroBytes } from "@/lib/solana/bytes";
import {
  SESSION_ANSWER_END,
  SESSION_ANSWER_OFFSET,
  SESSION_DISCRIMINATOR,
  SESSION_LENGTH,
  SESSION_STATUS_OFFSET,
} from "@/lib/solana/program";

export type DecodedPublicSession = {
  challengeId: bigint;
  creator: string;
  status: "open" | "settled";
  winner: string | null;
  answerWiped: boolean;
  attemptCount: number;
  bump: number;
};

export function decodePublicSessionAccount(
  data: Uint8Array,
): DecodedPublicSession {
  if (data.length !== SESSION_LENGTH) {
    throw new Error("Session account length does not match the M10 layout.");
  }
  if (!bytesEqual(data.subarray(0, 8), SESSION_DISCRIMINATOR)) {
    throw new Error("Account discriminator does not match Session.");
  }

  const addressDecoder = getAddressDecoder();
  let challengeId = BigInt(0);
  for (let index = 0; index < 8; index += 1) {
    challengeId |= BigInt(data[8 + index] ?? 0) << BigInt(8 * index);
  }
  const creator = addressDecoder.decode(data.subarray(16, 48));
  const statusByte = data[SESSION_STATUS_OFFSET] ?? 255;
  if (statusByte !== 0 && statusByte !== 1) {
    throw new Error("Session status is not a public gameplay state.");
  }
  const winnerBytes = data.subarray(49, 81);
  const winner = isZeroBytes(winnerBytes)
    ? null
    : addressDecoder.decode(winnerBytes);
  const answerWiped = isZeroBytes(
    data.subarray(SESSION_ANSWER_OFFSET, SESSION_ANSWER_END),
  );
  const attemptCount = data[625] ?? 0;
  const bump = data[626] ?? 0;

  return {
    challengeId,
    creator,
    status: statusByte === 1 ? "settled" : "open",
    winner,
    answerWiped,
    attemptCount,
    bump,
  };
}
