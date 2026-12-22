import {
  toChallengeDetail,
  type PublicChallengeRecord,
} from "@/lib/read-model/public-challenge";
import {
  mapChainStatusToPresentation,
  type DecodedPublicChallengeAccount,
} from "@/lib/solana/decode-challenge";
import { shortenAddress } from "@/lib/solana/config";
import { rawAmountToUiNumber } from "@/lib/solana/tokens";
import type { ChallengeDetail } from "@/lib/types/challenge";

export function mapDecodedChallengeToDetail(
  decoded: DecodedPublicChallengeAccount,
  challengeAccount: string,
  nowMs: number,
  mintDecimals = 0,
): ChallengeDetail {
  const expiresAtMs = Number(decoded.expiresAt) * 1000;
  const presentationState = mapChainStatusToPresentation(
    decoded.status,
    expiresAtMs,
    nowMs,
  );
  const winnerVisible =
    (decoded.status === "settled" || decoded.status === "claimed") &&
    decoded.winner !== null;
  const uiAmount = rawAmountToUiNumber(decoded.prizeAmount, mintDecimals);

  const record: PublicChallengeRecord = {
    id: decoded.challengeId.toString(),
    title: `Challenge ${decoded.challengeId.toString()}`,
    summary: decoded.clueUri
      ? `Public clue URI: ${decoded.clueUri}`
      : "Public Devnet challenge with no clue URI.",
    description: decoded.clueUri
      ? `This Devnet record exposes only public Challenge fields. Clue URI: ${decoded.clueUri}`
      : "This Devnet record exposes only public Challenge fields. No clue URI was stored.",
    difficulty: "operative",
    category: "vault",
    prize: {
      amount: uiAmount,
      asset: "TEST",
      simulated: false,
      decimals: mintDecimals,
      rawAmount: decoded.prizeAmount.toString(),
      mint: decoded.mint,
    },
    featured: false,
    startsAt: new Date(expiresAtMs).toISOString(),
    deadline: new Date(expiresAtMs).toISOString(),
    playerCount: 0,
    creatorPlaceholder: shortenAddress(decoded.creator, 6),
    rewardNote:
      "Prize amount is the public vault value recorded on the Challenge account. A successful claim means L1 accepted the returned session and paid Challenge.winner. It does not cryptographically attest TEE execution.",
    rules: [
      "Public fields are read from the Challenge account.",
      "Guesses are submitted only through the MagicBlock TEE path.",
      "The on-chain program remains the authority for claim, refund, and finalize.",
      "The upgrade authority is still active. This program is not immutable.",
    ],
    clues: [
      {
        id: `${decoded.challengeId.toString()}-clue-uri`,
        order: 1,
        title: "Public clue URI",
        body: decoded.clueUri || "No public clue URI was stored on this account.",
      },
    ],
    source: "devnet",
    creatorAddress: decoded.creator,
    winnerAddress: winnerVisible ? decoded.winner : null,
    chainStatus: decoded.status,
    challengeAccount,
    mintAddress: decoded.mint,
    vaultAddress: decoded.vault,
    sessionAddress: decoded.session,
    expiresAtUnix: decoded.expiresAt.toString(),
    prizeRaw: decoded.prizeAmount.toString(),
  };

  return toChallengeDetail(record, {
    presentationState,
    finalizedWinnerLabel: winnerVisible ? decoded.winner : null,
  });
}
