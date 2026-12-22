import {
  AccountRole,
  address,
  getAddressEncoder,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { concatBytes, i64Le, u32Le, u64Le } from "@/lib/solana/bytes";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  CLUERAID_PROGRAM_ID,
  DELEGATION_PROGRAM_ID,
  INSTRUCTIONS_SYSVAR_ID,
  MAGIC_CONTEXT_ID,
  MAGIC_PROGRAM_ID,
  MAGIC_VAULT_ID,
  PERMISSION_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TEE_VALIDATOR,
  TOKEN_PROGRAM_ID,
  instructionDiscriminator,
} from "@/lib/solana/program";

const addressEncoder = getAddressEncoder();

type Meta = {
  address: string;
  writable?: boolean;
  signer?: TransactionSigner | false;
};

function role(meta: Meta): AccountRole {
  if (meta.signer) {
    return meta.writable
      ? AccountRole.WRITABLE_SIGNER
      : AccountRole.READONLY_SIGNER;
  }
  return meta.writable ? AccountRole.WRITABLE : AccountRole.READONLY;
}

function ix(data: Uint8Array, accounts: Meta[]): Instruction {
  return {
    programAddress: address(CLUERAID_PROGRAM_ID),
    accounts: accounts.map((account) => {
      const base = {
        address: address(account.address),
        role: role(account),
      };
      return account.signer
        ? { ...base, signer: account.signer }
        : base;
    }),
    data,
  };
}

function signerMeta(
  signer: TransactionSigner,
  writable: boolean,
): Meta {
  return { address: signer.address, writable, signer };
}

export function buildInitializeAndDelegateInstruction(input: {
  creator: TransactionSigner;
  challenge: string;
  buffer: string;
  delegationRecord: string;
  delegationMetadata: string;
  session: string;
  vaultAuthority: string;
  creatorToken: string;
  vault: string;
  mint: string;
  challengeId: bigint;
  expiresAt: bigint;
  prizeAmount: bigint;
  clueUri: Uint8Array;
  validator?: string;
}): Instruction {
  const validator = input.validator ?? TEE_VALIDATOR;
  if (validator !== TEE_VALIDATOR) {
    throw new Error("initialize_and_delegate requires the public TEE validator.");
  }
  const data = concatBytes(
    instructionDiscriminator("initialize_and_delegate"),
    u64Le(input.challengeId),
    i64Le(input.expiresAt),
    u64Le(input.prizeAmount),
    u32Le(input.clueUri.length),
    input.clueUri,
  );
  return ix(data, [
    signerMeta(input.creator, true),
    { address: input.challenge, writable: true },
    { address: input.buffer, writable: true },
    { address: input.delegationRecord, writable: true },
    { address: input.delegationMetadata, writable: true },
    { address: input.session, writable: true },
    { address: input.vaultAuthority },
    { address: input.creatorToken, writable: true },
    { address: input.vault, writable: true },
    { address: input.mint },
    { address: validator },
    { address: TOKEN_PROGRAM_ID },
    { address: ASSOCIATED_TOKEN_PROGRAM_ID },
    { address: SYSTEM_PROGRAM_ID },
    { address: CLUERAID_PROGRAM_ID },
    { address: DELEGATION_PROGRAM_ID },
  ]);
}

export function buildPermissionInstruction(input: {
  name: "init_permission" | "set_private";
  creator: TransactionSigner;
  session: string;
  permission: string;
}): Instruction {
  return ix(instructionDiscriminator(input.name), [
    signerMeta(input.creator, true),
    { address: input.session, writable: true },
    { address: input.permission, writable: true },
    { address: PERMISSION_PROGRAM_ID },
    { address: MAGIC_VAULT_ID, writable: true },
    { address: MAGIC_PROGRAM_ID },
  ]);
}

export function buildSealAnswerInstruction(input: {
  creator: TransactionSigner;
  session: string;
  permission: string;
  answer: Uint8Array;
}): Instruction {
  if (input.answer.length !== 32) {
    throw new Error("seal_answer requires a 32-byte answer.");
  }
  return ix(
    concatBytes(instructionDiscriminator("seal_answer"), input.answer),
    [
      signerMeta(input.creator, false),
      { address: input.session, writable: true },
      { address: input.permission },
      { address: MAGIC_CONTEXT_ID },
      { address: MAGIC_PROGRAM_ID },
    ],
  );
}

export function buildSubmitGuessInstruction(input: {
  player: TransactionSigner;
  session: string;
  guess: Uint8Array;
}): Instruction {
  if (input.guess.length !== 32) {
    throw new Error("submit_guess requires a 32-byte guess.");
  }
  return ix(
    concatBytes(instructionDiscriminator("submit_guess"), input.guess),
    [
      signerMeta(input.player, false),
      { address: input.session, writable: true },
      { address: MAGIC_CONTEXT_ID },
      { address: MAGIC_PROGRAM_ID },
      { address: INSTRUCTIONS_SYSVAR_ID },
    ],
  );
}

export function buildSanitizeInstruction(input: {
  payer: TransactionSigner;
  session: string;
}): Instruction {
  return ix(instructionDiscriminator("sanitize"), [
    signerMeta(input.payer, false),
    { address: input.session, writable: true },
    { address: MAGIC_CONTEXT_ID },
    { address: MAGIC_PROGRAM_ID },
    { address: INSTRUCTIONS_SYSVAR_ID },
  ]);
}

export function buildUndelegateInstruction(input: {
  payer: TransactionSigner;
  session: string;
}): Instruction {
  return ix(instructionDiscriminator("undelegate"), [
    signerMeta(input.payer, true),
    { address: input.session, writable: true },
    { address: MAGIC_PROGRAM_ID },
    { address: MAGIC_CONTEXT_ID, writable: true },
  ]);
}

export function buildFinalizeInstruction(input: {
  payer: TransactionSigner;
  challenge: string;
  session: string;
  challengeId: bigint;
}): Instruction {
  return ix(
    concatBytes(instructionDiscriminator("finalize"), u64Le(input.challengeId)),
    [
      signerMeta(input.payer, false),
      { address: input.challenge, writable: true },
      { address: input.session },
    ],
  );
}

export function buildClaimInstruction(input: {
  winner: TransactionSigner;
  challenge: string;
  vaultAuthority: string;
  vault: string;
  destination: string;
  mint: string;
  challengeId: bigint;
}): Instruction {
  return ix(
    concatBytes(instructionDiscriminator("claim"), u64Le(input.challengeId)),
    [
      signerMeta(input.winner, false),
      { address: input.challenge, writable: true },
      { address: input.vaultAuthority },
      { address: input.vault, writable: true },
      { address: input.destination, writable: true },
      { address: input.mint },
      { address: TOKEN_PROGRAM_ID },
    ],
  );
}

export function buildRefundInstruction(input: {
  payer: TransactionSigner;
  challenge: string;
  vaultAuthority: string;
  vault: string;
  destination: string;
  mint: string;
  challengeId: bigint;
}): Instruction {
  return ix(
    concatBytes(instructionDiscriminator("refund"), u64Le(input.challengeId)),
    [
      signerMeta(input.payer, false),
      { address: input.challenge, writable: true },
      { address: input.vaultAuthority },
      { address: input.vault, writable: true },
      { address: input.destination, writable: true },
      { address: input.mint },
      { address: TOKEN_PROGRAM_ID },
    ],
  );
}

export function buildCreateAtaIdempotentInstruction(input: {
  payer: TransactionSigner;
  ata: string;
  owner: string;
  mint: string;
}): Instruction {
  return {
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM_ID),
    accounts: [
      {
        address: input.payer.address,
        role: AccountRole.WRITABLE_SIGNER,
        signer: input.payer,
      } as Instruction["accounts"] extends readonly (infer T)[] | undefined
        ? T
        : never,
      { address: address(input.ata), role: AccountRole.WRITABLE },
      { address: address(input.owner), role: AccountRole.READONLY },
      { address: address(input.mint), role: AccountRole.READONLY },
      { address: address(SYSTEM_PROGRAM_ID), role: AccountRole.READONLY },
      { address: address(TOKEN_PROGRAM_ID), role: AccountRole.READONLY },
    ],
    data: Uint8Array.of(1),
  };
}

export function instructionContainsBytes(
  instruction: Instruction,
  needle: Uint8Array,
): boolean {
  if (!instruction.data || needle.length === 0) {
    return false;
  }
  const haystack = instruction.data;
  outer: for (let index = 0; index <= haystack.length - needle.length; index += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[index + offset] !== needle[offset]) {
        continue outer;
      }
    }
    return true;
  }
  return false;
}

export function clueUriFromPublicText(value: string): Uint8Array {
  const encoded = new TextEncoder().encode(value.trim());
  if (encoded.length === 0) {
    throw new Error("Enter a public clue reference.");
  }
  if (encoded.length > 128) {
    throw new Error("The public clue URI must be 128 bytes or fewer.");
  }
  return encoded;
}

export function addressBytes(value: string): Uint8Array {
  return new Uint8Array(addressEncoder.encode(address(value) as Address));
}
