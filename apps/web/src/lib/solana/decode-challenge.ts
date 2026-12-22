import {
  getAddressDecoder,
  getI64Decoder,
  getU32Decoder,
  getU64Decoder,
  getU8Decoder,
} from "@solana/kit";
import type { ChallengeChainStatus } from "@/lib/types/challenge";

const ACCOUNT_DISCRIMINATOR_LENGTH = 8;
const PUBKEY_LENGTH = 32;
const CLUE_URI_MAX = 128;

/**
 * Anchor account discriminator for `account:Challenge`.
 * Computed as the first 8 bytes of sha256("account:Challenge").
 * This decoder is used only when the verified layout flag is set.
 */
export const CHALLENGE_ACCOUNT_DISCRIMINATOR = Uint8Array.from([
  119, 250, 161, 121, 119, 81, 22, 208,
]);

export type DecodedPublicChallengeAccount = {
  challengeId: bigint;
  creator: string;
  mint: string;
  vault: string;
  expiresAt: bigint;
  prizeAmount: bigint;
  clueUri: string;
  status: ChallengeChainStatus;
  winner: string | null;
  session: string;
  rentPayer: string;
  rollback: number;
  bump: number;
};

function readBytes(data: Uint8Array, offset: number, length: number): Uint8Array {
  if (offset + length > data.length) {
    throw new Error("Challenge account data is truncated.");
  }
  return data.subarray(offset, offset + length);
}

function decodeStatus(value: number): ChallengeChainStatus {
  switch (value) {
    case 1:
      return "active";
    case 2:
      return "settled";
    case 3:
      return "claimed";
    case 4:
      return "refunded";
    default:
      throw new Error("Challenge status is not a public money state.");
  }
}

function isDefaultPubkey(bytes: Uint8Array): boolean {
  return bytes.every((value) => value === 0);
}

export function decodeOptionBChallengeAccount(
  data: Uint8Array,
): DecodedPublicChallengeAccount {
  if (data.length < ACCOUNT_DISCRIMINATOR_LENGTH) {
    throw new Error("Challenge account is missing the Anchor discriminator.");
  }

  const discriminator = data.subarray(0, ACCOUNT_DISCRIMINATOR_LENGTH);
  if (
    discriminator.some(
      (value, index) => value !== CHALLENGE_ACCOUNT_DISCRIMINATOR[index],
    )
  ) {
    throw new Error("Account discriminator does not match Challenge.");
  }

  let offset = ACCOUNT_DISCRIMINATOR_LENGTH;
  const addressDecoder = getAddressDecoder();

  const challengeId = getU64Decoder().decode(readBytes(data, offset, 8));
  offset += 8;

  const creatorBytes = readBytes(data, offset, PUBKEY_LENGTH);
  const creator = addressDecoder.decode(creatorBytes);
  offset += PUBKEY_LENGTH;

  const mint = addressDecoder.decode(readBytes(data, offset, PUBKEY_LENGTH));
  offset += PUBKEY_LENGTH;

  const vault = addressDecoder.decode(readBytes(data, offset, PUBKEY_LENGTH));
  offset += PUBKEY_LENGTH;

  const expiresAt = getI64Decoder().decode(readBytes(data, offset, 8));
  offset += 8;

  const prizeAmount = getU64Decoder().decode(readBytes(data, offset, 8));
  offset += 8;

  const clueUriLength = Number(getU32Decoder().decode(readBytes(data, offset, 4)));
  offset += 4;
  if (clueUriLength > CLUE_URI_MAX) {
    throw new Error("Challenge clue URI exceeds the public 128-byte limit.");
  }
  const clueUriBytes = readBytes(data, offset, clueUriLength);
  offset += clueUriLength;
  const clueUri = new TextDecoder().decode(clueUriBytes);

  const status = decodeStatus(getU8Decoder().decode(readBytes(data, offset, 1)));
  offset += 1;

  const winnerBytes = readBytes(data, offset, PUBKEY_LENGTH);
  const winner = isDefaultPubkey(winnerBytes)
    ? null
    : addressDecoder.decode(winnerBytes);
  offset += PUBKEY_LENGTH;

  const session = addressDecoder.decode(readBytes(data, offset, PUBKEY_LENGTH));
  offset += PUBKEY_LENGTH;

  const rentPayer = addressDecoder.decode(readBytes(data, offset, PUBKEY_LENGTH));
  offset += PUBKEY_LENGTH;

  const rollback = getU8Decoder().decode(readBytes(data, offset, 1));
  offset += 1;
  const bump = getU8Decoder().decode(readBytes(data, offset, 1));
  offset += 1;

  if (offset !== data.length) {
    throw new Error(
      "Challenge account length does not match the verified Option B layout.",
    );
  }

  return {
    challengeId,
    creator,
    mint,
    vault,
    expiresAt,
    prizeAmount,
    clueUri,
    status,
    winner,
    session,
    rentPayer,
    rollback,
    bump,
  };
}

export function mapChainStatusToPresentation(
  status: ChallengeChainStatus,
  expiresAtMs: number,
  nowMs: number,
): "active" | "awaiting_settlement" | "settled" | "claimed" | "expired_refunded" {
  if (status === "settled") {
    return "settled";
  }
  if (status === "claimed") {
    return "claimed";
  }
  if (status === "refunded") {
    return "expired_refunded";
  }
  return nowMs >= expiresAtMs ? "awaiting_settlement" : "active";
}
