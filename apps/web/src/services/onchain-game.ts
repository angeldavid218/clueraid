"use client";

import {
  fetchAccount,
  fetchClockUnix,
  fetchDecodedChallenge,
  fetchMintDecimals,
  fetchTokenAmount,
  observeSession,
  waitForReturnedSession,
} from "@/lib/solana/accounts";
import { wipeBytes } from "@/lib/solana/bytes";
import { getSolanaConfig } from "@/lib/solana/config";
import { encodeCanonicalSecret } from "@/lib/solana/encode-secret";
import {
  buildClaimInstruction,
  buildCreateAtaIdempotentInstruction,
  buildFinalizeInstruction,
  buildInitializeAndDelegateInstruction,
  buildPermissionInstruction,
  buildRefundInstruction,
  buildSanitizeInstruction,
  buildSealAnswerInstruction,
  buildSubmitGuessInstruction,
  buildUndelegateInstruction,
  clueUriFromPublicText,
  instructionContainsBytes,
} from "@/lib/solana/instructions";
import {
  deriveAssociatedTokenAddress,
  deriveChallengeAddresses,
  deriveDelegationAccounts,
  derivePermissionAddress,
} from "@/lib/solana/pda";
import { TEE_VALIDATOR } from "@/lib/solana/program";
import { parseUiAmountToRaw } from "@/lib/solana/tokens";
import {
  authorizeTeeWallet,
  confirmPrivatePermission,
  sendTeeTransaction,
  verifyConfiguredTeeIntegrity,
} from "@/lib/solana/tee";
import { normalizeSolanaError } from "@/lib/solana/errors";
import {
  sendL1Instructions,
  type WalletActionContext,
} from "@/services/wallet-context";

export type StageSignature = {
  stage: string;
  layer: "l1" | "tee";
  signature: string;
};

export type CreateFlowResult = {
  status:
    | "blocked_unavailable"
    | "wallet_required"
    | "wrong_network"
    | "rejected"
    | "failed"
    | "funded_unsealed"
    | "confirmed";
  message: string;
  signature: string | null;
  challengeId: string | null;
  challengeAccount: string | null;
  stages: StageSignature[];
};

function requireWrites(flag: boolean, label: string): string | null {
  const config = getSolanaConfig();
  if (!config.readsEnabled || !config.programId) {
    return "The verified M10 program is not configured.";
  }
  if (!flag) {
    return `${label} is disabled by configuration.`;
  }
  return null;
}

function walletGate(wallet: WalletActionContext | null): CreateFlowResult | null {
  if (!wallet) {
    return {
      status: "wallet_required",
      message: "Connect a Devnet wallet before sending a transaction.",
      signature: null,
      challengeId: null,
      challengeAccount: null,
      stages: [],
    };
  }
  if (wallet.wrongNetwork) {
    return {
      status: "wrong_network",
      message: "Switch the wallet to Solana Devnet before signing.",
      signature: null,
      challengeId: null,
      challengeAccount: null,
      stages: [],
    };
  }
  return null;
}

async function ensureAta(input: {
  wallet: WalletActionContext;
  owner: string;
  mint: string;
}): Promise<string> {
  const ata = await deriveAssociatedTokenAddress(input.owner, input.mint);
  const existing = await fetchAccount(ata);
  if (!existing) {
    await sendL1Instructions(input.wallet.client, [
      buildCreateAtaIdempotentInstruction({
        payer: input.wallet.signer,
        ata,
        owner: input.owner,
        mint: input.mint,
      }),
    ]);
  }
  return ata;
}

async function teeSession(wallet: WalletActionContext) {
  await verifyConfiguredTeeIntegrity();
  return authorizeTeeWallet({
    walletAddress: wallet.walletAddress,
    signMessage: wallet.signMessage,
  });
}

export async function createAndSealChallenge(input: {
  wallet: WalletActionContext | null;
  mint: string;
  amountUi: string;
  expiresAtIso: string;
  clueUri: string;
  secret: string;
  resumeChallengeId?: string | null;
}): Promise<CreateFlowResult> {
  const blocked = requireWrites(getSolanaConfig().writes.create, "Create");
  if (blocked) {
    return {
      status: "blocked_unavailable",
      message: blocked,
      signature: null,
      challengeId: null,
      challengeAccount: null,
      stages: [],
    };
  }
  const gated = walletGate(input.wallet);
  if (gated || !input.wallet) {
    return gated!;
  }

  const wallet = input.wallet;
  const stages: StageSignature[] = [];
  let secretBytes: Uint8Array | null = null;
  const challengeId = input.resumeChallengeId
    ? BigInt(input.resumeChallengeId)
    : BigInt(Date.now());

  try {
    secretBytes = encodeCanonicalSecret(input.secret);
    const decimals = await fetchMintDecimals(input.mint);
    const prizeAmount = parseUiAmountToRaw(input.amountUi, decimals);
    const expiresAt = BigInt(Math.floor(new Date(input.expiresAtIso).getTime() / 1000));
    const now = await fetchClockUnix();
    if (expiresAt <= now) {
      throw new Error("Expiration must be in the future according to the Solana clock.");
    }
    const clueUri = clueUriFromPublicText(input.clueUri);
    const addresses = await deriveChallengeAddresses(challengeId, input.mint);
    const existing = await fetchAccount(addresses.challenge);

    if (!existing) {
      const creatorToken = await deriveAssociatedTokenAddress(
        wallet.walletAddress,
        input.mint,
      );
      const creatorAta = await fetchAccount(creatorToken);
      if (!creatorAta) {
        throw new Error(
          "The creator token account for this mint was not found. Fund or create it before publishing.",
        );
      }
      const balance = await fetchTokenAmount(creatorToken);
      if (balance === null || balance < prizeAmount) {
        throw new Error("The connected wallet does not have enough prize tokens.");
      }
      const delegation = await deriveDelegationAccounts(addresses.session);
      const initIx = buildInitializeAndDelegateInstruction({
        creator: wallet.signer,
        challenge: addresses.challenge,
        buffer: delegation.buffer,
        delegationRecord: delegation.record,
        delegationMetadata: delegation.metadata,
        session: addresses.session,
        vaultAuthority: addresses.vaultAuthority,
        creatorToken,
        vault: addresses.vault,
        mint: input.mint,
        challengeId,
        expiresAt,
        prizeAmount,
        clueUri,
        validator: TEE_VALIDATOR,
      });
      if (instructionContainsBytes(initIx, secretBytes)) {
        throw new Error("Refusing to send a create transaction that contains the secret.");
      }
      const created = await sendL1Instructions(wallet.client, [initIx]);
      stages.push({
        stage: "initialize_and_delegate",
        layer: "l1",
        signature: created.signature,
      });
    } else {
      const decoded = await fetchDecodedChallenge(addresses.challenge);
      if (!decoded || decoded.creator !== wallet.walletAddress) {
        throw new Error(
          "A challenge account already exists for this id, and the connected wallet is not its creator.",
        );
      }
    }

    const session = await observeSession(addresses.session);
    if (!session.delegated && !session.returnedToProgram) {
      throw new Error("The session account was not found after funding.");
    }

    try {
      const auth = await teeSession(wallet);
      const permission = await derivePermissionAddress(addresses.session);
      const initPermission = await sendTeeTransaction({
        rpcUrl: auth.rpcUrl,
        signer: wallet.signer,
        instructions: [
          buildPermissionInstruction({
            name: "init_permission",
            creator: wallet.signer,
            session: addresses.session,
            permission,
          }),
        ],
      });
      stages.push({
        stage: "init_permission",
        layer: "tee",
        signature: initPermission.signature,
      });
      const setPrivate = await sendTeeTransaction({
        rpcUrl: auth.rpcUrl,
        signer: wallet.signer,
        instructions: [
          buildPermissionInstruction({
            name: "set_private",
            creator: wallet.signer,
            session: addresses.session,
            permission,
          }),
        ],
      });
      stages.push({
        stage: "set_private",
        layer: "tee",
        signature: setPrivate.signature,
      });
      await confirmPrivatePermission({
        rpcUrl: auth.rpcUrl,
        session: addresses.session,
      });
      const sealed = await sendTeeTransaction({
        rpcUrl: auth.rpcUrl,
        signer: wallet.signer,
        instructions: [
          buildSealAnswerInstruction({
            creator: wallet.signer,
            session: addresses.session,
            permission,
            answer: secretBytes,
          }),
        ],
      });
      stages.push({
        stage: "seal_answer",
        layer: "tee",
        signature: sealed.signature,
      });
    } catch (error) {
      const normalized = normalizeSolanaError(error);
      return {
        status: "funded_unsealed",
        message: `The challenge was funded on Devnet, but private sealing did not finish. Retry sealing without creating a second vault. ${normalized.message}`,
        signature: stages.find((stage) => stage.layer === "l1")?.signature ?? null,
        challengeId: challengeId.toString(),
        challengeAccount: addresses.challenge,
        stages,
      };
    }

    const decoded = await fetchDecodedChallenge(addresses.challenge);
    return {
      status: "confirmed",
      message:
        "Challenge funded on Devnet and the answer was sealed on the MagicBlock TEE.",
      signature: stages.find((stage) => stage.layer === "l1")?.signature ?? stages[0]?.signature ?? null,
      challengeId: decoded?.challengeId.toString() ?? challengeId.toString(),
      challengeAccount: addresses.challenge,
      stages,
    };
  } catch (error) {
    const normalized = normalizeSolanaError(error);
    return {
      status: normalized.code === "wallet_rejected" ? "rejected" : "failed",
      message: normalized.message,
      signature: stages.find((stage) => stage.layer === "l1")?.signature ?? null,
      challengeId: stages.length > 0 ? challengeId.toString() : null,
      challengeAccount: null,
      stages,
    };
  } finally {
    wipeBytes(secretBytes);
  }
}

export async function submitPrivateGuess(input: {
  wallet: WalletActionContext | null;
  challengeId: string;
  guess: string;
}): Promise<{
  status: "accepted_for_processing" | "rejected_empty" | "blocked_unavailable" | "failed";
  message: string;
  signature: string | null;
}> {
  if (input.guess.trim().length === 0) {
    return {
      status: "rejected_empty",
      message: "Enter an answer before submitting.",
      signature: null,
    };
  }
  const blocked = requireWrites(getSolanaConfig().writes.guess, "Guess submission");
  if (blocked) {
    return { status: "blocked_unavailable", message: blocked, signature: null };
  }
  if (!input.wallet || input.wallet.wrongNetwork) {
    return {
      status: "failed",
      message: "Connect a Devnet wallet before submitting a confidential guess.",
      signature: null,
    };
  }

  let guessBytes: Uint8Array | null = null;
  try {
    guessBytes = encodeCanonicalSecret(input.guess);
    const challenge = await loadChallengeById(input.challengeId);
    if (!challenge) {
      throw new Error("The challenge account was not found.");
    }
    if (challenge.creator === input.wallet.walletAddress) {
      throw new Error("The creator cannot submit a guess.");
    }
    if (challenge.status !== "active") {
      throw new Error("This challenge is not active.");
    }
    const session = await observeSession(challenge.session);
    if (!session.delegated) {
      throw new Error("Guesses can be submitted only while the session is delegated to the TEE.");
    }
    const auth = await teeSession(input.wallet);
    const sent = await sendTeeTransaction({
      rpcUrl: auth.rpcUrl,
      signer: input.wallet.signer,
      instructions: [
        buildSubmitGuessInstruction({
          player: input.wallet.signer,
          session: challenge.session,
          guess: guessBytes,
        }),
      ],
    });
    return {
      status: "accepted_for_processing",
      message:
        "The guess transaction was confirmed by the MagicBlock TEE. This interface does not report whether the guess matched.",
      signature: sent.signature,
    };
  } catch (error) {
    return {
      status: "failed",
      message: normalizeSolanaError(error).message,
      signature: null,
    };
  } finally {
    wipeBytes(guessBytes);
  }
}

async function loadChallengeById(challengeId: string) {
  const config = getSolanaConfig();
  if (!config.programId) {
    return null;
  }
  const addresses = await deriveChallengeAddresses(
    BigInt(challengeId),
    config.prizeMint,
  );
  const decoded = await fetchDecodedChallenge(addresses.challenge);
  if (decoded) {
    return decoded;
  }
  return null;
}

export async function loadChallengeByPublicId(challengeId: string) {
  const { chainChallengeRepository } = await import(
    "@/services/chain-challenge-repository"
  );
  return chainChallengeRepository.getChallengeById(challengeId);
}

export async function sanitizeAndUndelegate(input: {
  wallet: WalletActionContext;
  challengeId: string;
  session: string;
}): Promise<{ signatures: StageSignature[]; message: string }> {
  const blocked = requireWrites(getSolanaConfig().writes.finalize, "Settlement");
  if (blocked) {
    throw new Error(blocked);
  }
  const observation = await observeSession(input.session);
  if (observation.returnedToProgram) {
    return {
      signatures: [],
      message: "The session has already returned to the game program.",
    };
  }
  if (!observation.delegated) {
    throw new Error("The session is not currently delegated.");
  }
  const auth = await teeSession(input.wallet);
  const signatures: StageSignature[] = [];
  const sanitized = await sendTeeTransaction({
    rpcUrl: auth.rpcUrl,
    signer: input.wallet.signer,
    instructions: [
      buildSanitizeInstruction({
        payer: input.wallet.signer,
        session: input.session,
      }),
    ],
  });
  signatures.push({
    stage: "sanitize",
    layer: "tee",
    signature: sanitized.signature,
  });
  const undelegated = await sendTeeTransaction({
    rpcUrl: auth.rpcUrl,
    signer: input.wallet.signer,
    instructions: [
      buildUndelegateInstruction({
        payer: input.wallet.signer,
        session: input.session,
      }),
    ],
  });
  signatures.push({
    stage: "undelegate",
    layer: "tee",
    signature: undelegated.signature,
  });
  const returned = await waitForReturnedSession(input.session);
  if (!returned.returnedToProgram || !returned.decoded?.answerWiped) {
    throw new Error("The returned session was not a wiped program-owned image.");
  }
  return {
    signatures,
    message: "The session was sanitized, undelegated, and returned to L1.",
  };
}

export async function finalizeChallenge(input: {
  wallet: WalletActionContext;
  challengeId: string;
  challengeAccount: string;
  session: string;
}): Promise<{ signature: string }> {
  const blocked = requireWrites(getSolanaConfig().writes.finalize, "Finalize");
  if (blocked) {
    throw new Error(blocked);
  }
  const challenge = await fetchDecodedChallenge(input.challengeAccount);
  if (!challenge || challenge.status !== "active") {
    throw new Error("Finalize requires an Active challenge.");
  }
  const session = await observeSession(input.session);
  if (!session.returnedToProgram) {
    throw new Error("Finalize requires the session to be owned by the game program.");
  }
  if (session.decoded?.status !== "settled" || !session.decoded.answerWiped) {
    throw new Error("Finalize requires a settled session whose answer bytes are wiped.");
  }
  if (session.decoded.challengeId.toString() !== input.challengeId) {
    throw new Error("The returned session does not belong to this challenge.");
  }
  const vaultBefore = challenge.vault
    ? await fetchTokenAmount(challenge.vault)
    : null;
  const sent = await sendL1Instructions(input.wallet.client, [
    buildFinalizeInstruction({
      payer: input.wallet.signer,
      challenge: input.challengeAccount,
      session: input.session,
      challengeId: BigInt(input.challengeId),
    }),
  ]);
  const after = await fetchDecodedChallenge(input.challengeAccount);
  const vaultAfter = challenge.vault
    ? await fetchTokenAmount(challenge.vault)
    : null;
  if (vaultBefore !== null && vaultAfter !== null && vaultBefore !== vaultAfter) {
    throw new Error("Finalize unexpectedly changed the vault balance.");
  }
  if (after?.status !== "settled") {
    throw new Error("Finalize confirmed, but the challenge is not Settled.");
  }
  return sent;
}

export async function claimPrize(input: {
  wallet: WalletActionContext;
  challengeId: string;
  challengeAccount: string;
}): Promise<{ signature: string }> {
  const blocked = requireWrites(getSolanaConfig().writes.claim, "Claim");
  if (blocked) {
    throw new Error(blocked);
  }
  const challenge = await fetchDecodedChallenge(input.challengeAccount);
  if (!challenge || challenge.status !== "settled") {
    throw new Error("Claim requires a Settled challenge.");
  }
  if (challenge.winner !== input.wallet.walletAddress) {
    throw new Error("Only the recorded winner can claim this prize.");
  }
  const destination = await ensureAta({
    wallet: input.wallet,
    owner: challenge.winner,
    mint: challenge.mint,
  });
  const addresses = await deriveChallengeAddresses(
    challenge.challengeId,
    challenge.mint,
  );
  return sendL1Instructions(input.wallet.client, [
    buildClaimInstruction({
      winner: input.wallet.signer,
      challenge: input.challengeAccount,
      vaultAuthority: addresses.vaultAuthority,
      vault: challenge.vault,
      destination,
      mint: challenge.mint,
      challengeId: challenge.challengeId,
    }),
  ]);
}

export async function refundPrize(input: {
  wallet: WalletActionContext;
  challengeId: string;
  challengeAccount: string;
}): Promise<{ signature: string }> {
  const blocked = requireWrites(getSolanaConfig().writes.refund, "Refund");
  if (blocked) {
    throw new Error(blocked);
  }
  const challenge = await fetchDecodedChallenge(input.challengeAccount);
  if (!challenge || challenge.status !== "active") {
    throw new Error("Refund requires an Active challenge.");
  }
  const now = await fetchClockUnix();
  if (now < challenge.expiresAt) {
    throw new Error("Refund is unavailable until the Solana clock reaches expires_at.");
  }
  const destination = await ensureAta({
    wallet: input.wallet,
    owner: challenge.creator,
    mint: challenge.mint,
  });
  const addresses = await deriveChallengeAddresses(
    challenge.challengeId,
    challenge.mint,
  );
  return sendL1Instructions(input.wallet.client, [
    buildRefundInstruction({
      payer: input.wallet.signer,
      challenge: input.challengeAccount,
      vaultAuthority: addresses.vaultAuthority,
      vault: challenge.vault,
      destination,
      mint: challenge.mint,
      challengeId: challenge.challengeId,
    }),
  ]);
}

export async function readSettlementSnapshot(challengeAccount: string) {
  const challenge = await fetchDecodedChallenge(challengeAccount);
  if (!challenge) {
    return null;
  }
  const session = await observeSession(challenge.session);
  const vaultAmount = await fetchTokenAmount(challenge.vault);
  const clock = await fetchClockUnix();
  return { challenge, session, vaultAmount, clock };
}
