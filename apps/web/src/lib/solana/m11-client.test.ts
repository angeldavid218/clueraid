import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decodeOptionBChallengeAccount } from "@/lib/solana/decode-challenge";
import { decodePublicSessionAccount } from "@/lib/solana/decode-session";
import {
  canonicalizeSecretPhrase,
  encodeCanonicalSecret,
} from "@/lib/solana/encode-secret";
import {
  buildClaimInstruction,
  buildFinalizeInstruction,
  buildInitializeAndDelegateInstruction,
  buildRefundInstruction,
  buildSealAnswerInstruction,
  buildSubmitGuessInstruction,
  instructionContainsBytes,
} from "@/lib/solana/instructions";
import {
  deriveChallengeAddress,
  deriveChallengeAddresses,
} from "@/lib/solana/pda";
import {
  inspectPermissionAccount,
  permissionReadAllowsSeal,
} from "@/lib/solana/permission";
import {
  CHALLENGE_DISCRIMINATOR,
  CLUERAID_PROGRAM_ID,
  M10_TEST_MINT,
  SESSION_DISCRIMINATOR,
  TEE_VALIDATOR,
  instructionDiscriminator,
} from "@/lib/solana/program";
import { normalizeSolanaError } from "@/lib/solana/errors";
import { redactSensitiveText } from "@/lib/solana/redact";
import {
  decodeMintDecimals,
  formatRawAmount,
  parseUiAmountToRaw,
} from "@/lib/solana/tokens";
import type { TransactionSigner } from "@solana/kit";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");

function fakeSigner(address: string): TransactionSigner {
  return {
    address: address as TransactionSigner["address"],
    signTransactions: async (transactions) => transactions,
  };
}

function encodeChallengeFixture(clue: string, status: number): Uint8Array {
  const clueBytes = new TextEncoder().encode(clue);
  const data = new Uint8Array(231 + clueBytes.length);
  data.set(CHALLENGE_DISCRIMINATOR, 0);
  data[8] = 7;
  const view = new DataView(data.buffer);
  view.setUint32(128, clueBytes.length, true);
  data.set(clueBytes, 132);
  data[132 + clueBytes.length] = status;
  return data;
}

describe("M11 reads", () => {
  it("uses the verified M10 program id and IDL address", () => {
    const idl = JSON.parse(
      readFileSync(join(ROOT, "game/idl/clueraid.json"), "utf8"),
    ) as { address: string };
    expect(CLUERAID_PROGRAM_ID).toBe(
      "Fwb7CgKHFRRFgbSn9ZYRvgb3J2yc9tnq1M69B7WmhMM2",
    );
    expect(idl.address).toBe(CLUERAID_PROGRAM_ID);
  });

  it("derives challenge PDAs from little-endian u64 ids", async () => {
    const derived = await deriveChallengeAddresses(BigInt(7), M10_TEST_MINT);
    expect(derived.challenge).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
    expect(derived.session).not.toBe(derived.challenge);
    expect(derived.vault).not.toBe(derived.vaultAuthority);
    await expect(deriveChallengeAddress(BigInt(7))).resolves.toBe(
      derived.challenge,
    );
  });

  it("derives the M10 happy-path challenge PDA from its numeric id", async () => {
    await expect(
      deriveChallengeAddress(BigInt("17979101991112")),
    ).resolves.toBe("H62JJgdMCqdzcrxA9gR8ccDDcEMyQi6Yh1uQE5gM4e6T");
  });

  it("decodes option B challenge accounts and status values", () => {
    const decoded = decodeOptionBChallengeAccount(
      encodeChallengeFixture("clue", 1),
    );
    expect(decoded.challengeId).toBe(BigInt(7));
    expect(decoded.status).toBe("active");
    expect(decoded.clueUri).toBe("clue");
    expect(() =>
      decodeOptionBChallengeAccount(encodeChallengeFixture("clue", 9)),
    ).toThrow(/status/);
  });

  it("converts token amounts using mint decimals", () => {
    expect(parseUiAmountToRaw("1000", 0)).toBe(BigInt(1000));
    expect(parseUiAmountToRaw("1.25", 2)).toBe(BigInt(125));
    expect(formatRawAmount(BigInt(125), 2)).toBe("1.25");
    const mint = new Uint8Array(82);
    mint[44] = 6;
    expect(decodeMintDecimals(mint)).toBe(6);
  });
});

describe("M11 create builders", () => {
  it("builds initialize_and_delegate with the TEE validator and no answer bytes", async () => {
    const creator = fakeSigner("11111111111111111111111111111112");
    const derived = await deriveChallengeAddresses(BigInt(42), M10_TEST_MINT);
    const secret = encodeCanonicalSecret("Hidden Phrase");
    const ix = buildInitializeAndDelegateInstruction({
      creator,
      challenge: derived.challenge,
      buffer: derived.challenge,
      delegationRecord: derived.session,
      delegationMetadata: derived.vault,
      session: derived.session,
      vaultAuthority: derived.vaultAuthority,
      creatorToken: derived.vault,
      vault: derived.vault,
      mint: M10_TEST_MINT,
      challengeId: BigInt(42),
      expiresAt: BigInt(1800000000),
      prizeAmount: BigInt(1000),
      clueUri: new TextEncoder().encode("public-clue"),
    });
    expect(ix.programAddress).toBe(CLUERAID_PROGRAM_ID);
    expect(ix.accounts?.some((account) => account.address === TEE_VALIDATOR)).toBe(
      true,
    );
    expect(instructionContainsBytes(ix, secret)).toBe(false);
    expect(Array.from(ix.data?.subarray(0, 8) ?? [])).toEqual(
      Array.from(instructionDiscriminator("initialize_and_delegate")),
    );
  });

  it("requires a 32-byte seal payload and keeps it off L1 builders", () => {
    const creator = fakeSigner("11111111111111111111111111111112");
    const answer = encodeCanonicalSecret("vault");
    const seal = buildSealAnswerInstruction({
      creator,
      session: "11111111111111111111111111111112",
      permission: "11111111111111111111111111111113",
      answer,
    });
    expect(instructionContainsBytes(seal, answer)).toBe(true);
    expect(seal.data?.length).toBe(40);
  });
});

describe("M11 guess and settlement builders", () => {
  it("builds a TEE guess instruction and redacts auth tokens", () => {
    const player = fakeSigner("11111111111111111111111111111112");
    const guess = encodeCanonicalSecret("open sesame");
    const ix = buildSubmitGuessInstruction({
      player,
      session: "11111111111111111111111111111113",
      guess,
    });
    expect(instructionContainsBytes(ix, guess)).toBe(true);
    expect(
      redactSensitiveText(
        "https://devnet-tee.magicblock.app?token=super-secret-token",
      ),
    ).toBe("https://devnet-tee.magicblock.app?token=REDACTED");
    expect(
      normalizeSolanaError(
        new Error(
          "request failed https://devnet-tee.magicblock.app?token=super-secret-token",
        ),
      ).message,
    ).toBe("request failed https://devnet-tee.magicblock.app?token=REDACTED");
    expect(canonicalizeSecretPhrase("  Open   SESAME ")).toBe("open sesame");
  });

  it("keeps claim and refund free of a session account", () => {
    const signer = fakeSigner("11111111111111111111111111111112");
    const claim = buildClaimInstruction({
      winner: signer,
      challenge: "11111111111111111111111111111113",
      vaultAuthority: "11111111111111111111111111111114",
      vault: "11111111111111111111111111111115",
      destination: "11111111111111111111111111111116",
      mint: M10_TEST_MINT,
      challengeId: BigInt(1),
    });
    const refund = buildRefundInstruction({
      payer: signer,
      challenge: "11111111111111111111111111111113",
      vaultAuthority: "11111111111111111111111111111114",
      vault: "11111111111111111111111111111115",
      destination: "11111111111111111111111111111116",
      mint: M10_TEST_MINT,
      challengeId: BigInt(1),
    });
    const finalize = buildFinalizeInstruction({
      payer: signer,
      challenge: "11111111111111111111111111111113",
      session: "11111111111111111111111111111117",
      challengeId: BigInt(1),
    });
    expect(claim.accounts).toHaveLength(7);
    expect(refund.accounts).toHaveLength(7);
    expect(finalize.accounts).toHaveLength(3);
  });

  it("accepts a private empty-member permission account", async () => {
    const derived = await deriveChallengeAddresses(BigInt(9), M10_TEST_MINT);
    const data = new Uint8Array(35);
    const sessionBytes = Buffer.from(
      // session address bytes
      await (async () => {
        const { getAddressEncoder, address } = await import("@solana/kit");
        return getAddressEncoder().encode(address(derived.session));
      })(),
    );
    data.set(sessionBytes, 2);
    data[34] = 1;
    const inspection = inspectPermissionAccount({
      owner: "ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1",
      data,
      session: derived.session,
    });
    expect(inspection.readyForSeal).toBe(true);
    expect(
      permissionReadAllowsSeal({
        owner: "ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1",
        data,
        session: derived.session,
      }),
    ).toBe(true);
  });

  it("treats a hidden permission read as sealable after privacy is enabled", async () => {
    const derived = await deriveChallengeAddresses(BigInt(9), M10_TEST_MINT);
    expect(
      permissionReadAllowsSeal({
        owner: null,
        data: null,
        session: derived.session,
      }),
    ).toBe(true);

    const publicPermission = new Uint8Array(35);
    const sessionBytes = Buffer.from(
      await (async () => {
        const { getAddressEncoder, address } = await import("@solana/kit");
        return getAddressEncoder().encode(address(derived.session));
      })(),
    );
    publicPermission.set(sessionBytes, 2);
    publicPermission[34] = 0;
    expect(
      permissionReadAllowsSeal({
        owner: "ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1",
        data: publicPermission,
        session: derived.session,
      }),
    ).toBe(false);
  });

  it("decodes a wiped settled session without exposing answer bytes", () => {
    const data = new Uint8Array(627);
    data.set(SESSION_DISCRIMINATOR, 0);
    data[48] = 1;
    const decoded = decodePublicSessionAccount(data);
    expect(decoded.status).toBe("settled");
    expect(decoded.answerWiped).toBe(true);
    expect(decoded.winner).toBeNull();
  });
});
