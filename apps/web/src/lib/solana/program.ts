import idl from "./clueraid.json";

export const CLUERAID_PROGRAM_ID =
  "Fwb7CgKHFRRFgbSn9ZYRvgb3J2yc9tnq1M69B7WmhMM2";
export const CLUERAID_LAYOUT = "option-b-challenge-v1";
export const MAGICBLOCK_TEE_RPC = "https://devnet-tee.magicblock.app";
export const TEE_VALIDATOR = "MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo";
export const DEFAULT_VALIDATOR = "MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57";
export const DELEGATION_PROGRAM_ID =
  "DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh";
export const PERMISSION_PROGRAM_ID =
  "ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1";
export const MAGIC_PROGRAM_ID = "Magic11111111111111111111111111111111111111";
export const MAGIC_CONTEXT_ID = "MagicContext1111111111111111111111111111111";
export const MAGIC_VAULT_ID = "MagicVau1t999999999999999999999999999999999";
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ASSOCIATED_TOKEN_PROGRAM_ID =
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const INSTRUCTIONS_SYSVAR_ID =
  "Sysvar1nstructions1111111111111111111111111";
export const CLOCK_SYSVAR_ID = "SysvarC1ock11111111111111111111111111111111";
export const DEFAULT_PUBKEY = "11111111111111111111111111111111";
export const M10_TEST_MINT = "HWW1AhtWgbji5bRc5N2y8oRnAFDXSSNVVXgugsPZGtw7";

export const EXPERIMENTAL_PROGRAM_IDS = [
  "Fn8tmrH5Um6ENddFzu2TRMCQdGadvARB5CHC8Djwwuqz",
  "GQkqkJcNqLsLBBDSUXVwTpzHQPxMhtmUNNBRuP9tCbUT",
  "DN5t3zumi2QprbGhH1WWq9jPRGoksZbf7V77EGkPYSSw",
  "BogwMEUtivfC4n9TBDoAFXngptjix9VpupwzHD7Yg1Pp",
  "HFDCAw9X4o8tGP4BMffXTwzW4fjP9Xvv6hCJBGwyTtP1",
] as const;

export const SESSION_LENGTH = 627;
export const SESSION_STATUS_OFFSET = 48;
export const SESSION_ANSWER_OFFSET = 81;
export const SESSION_ANSWER_END = 113;
export const PERMISSION_HEADER = 35;
export const PERMISSION_ACCOUNT_OFFSET = 2;
export const PERMISSION_PRIVATE_OFFSET = 34;
export const PERMISSION_MEMBER_SIZE = 33;
export const CLUE_URI_MAX = 128;
export const CHALLENGE_DISCRIMINATOR = Uint8Array.from([
  119, 250, 161, 121, 119, 81, 22, 208,
]);
export const SESSION_DISCRIMINATOR = Uint8Array.from([
  243, 81, 72, 115, 214, 188, 72, 144,
]);

export const CLUERAID_IDL = idl;

export type ClueraidInstructionName =
  | "initialize_and_delegate"
  | "init_permission"
  | "set_private"
  | "seal_answer"
  | "submit_guess"
  | "sanitize"
  | "undelegate"
  | "finalize"
  | "claim"
  | "refund";

export function instructionDiscriminator(
  name: ClueraidInstructionName,
): Uint8Array {
  const entry = idl.instructions.find((instruction) => instruction.name === name);
  if (!entry) {
    throw new Error(`IDL is missing instruction ${name}.`);
  }
  return Uint8Array.from(entry.discriminator);
}

export function isExperimentalProgramId(programId: string): boolean {
  return (EXPERIMENTAL_PROGRAM_IDS as readonly string[]).includes(programId);
}

export function assertIntegratedProgramId(programId: string): void {
  if (isExperimentalProgramId(programId)) {
    throw new Error(
      "Experimental M1–M5 program IDs cannot be used as the ClueRaid game program.",
    );
  }
  if (programId !== CLUERAID_PROGRAM_ID) {
    throw new Error(
      "Configured program ID does not match the verified M10 ClueRaid program.",
    );
  }
}
