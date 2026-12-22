/**
 * Local layout checks. Does not send a transaction.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const IDL_PATH = join(ROOT, "target/idl/clueraid.json");

function discriminator(prefix, name) {
  return createHash("sha256").update(`${prefix}:${name}`).digest().subarray(0, 8);
}

function challengeSpace(clueLen) {
  return 8 + 8 + 32 + 32 + 32 + 8 + 8 + 4 + clueLen + 1 + 32 + 32 + 32 + 1 + 1;
}

const expectedChallengeDisc = Uint8Array.from([119, 250, 161, 121, 119, 81, 22, 208]);
const actual = discriminator("account", "Challenge");
if (Buffer.compare(Buffer.from(actual), Buffer.from(expectedChallengeDisc)) !== 0) {
  throw new Error(`Challenge discriminator mismatch: ${Array.from(actual)}`);
}

if (challengeSpace(0) !== 231 || challengeSpace(12) !== 243 || challengeSpace(128) !== 359) {
  throw new Error("Challenge Borsh lengths drifted from option-b-challenge-v1");
}

const sessionSpace = 8 + 8 + 32 + 1 + 32 + 32 + 32 * 16 + 1 + 1;
if (sessionSpace !== 627) {
  throw new Error(`Session space ${sessionSpace} is not 627`);
}

if (!existsSync(IDL_PATH)) {
  console.log("layout constants PASS; IDL not built yet");
  process.exit(0);
}

const idl = JSON.parse(readFileSync(IDL_PATH, "utf8"));
const challenge = idl.accounts.find((entry) => entry.name === "Challenge");
const session = idl.accounts.find((entry) => entry.name === "Session");
if (!challenge || !session) throw new Error("IDL is missing Challenge or Session");
if (Buffer.compare(Buffer.from(challenge.discriminator), Buffer.from(expectedChallengeDisc)) !== 0) {
  throw new Error("IDL Challenge discriminator does not match UI-4");
}

const challengeType = idl.types.find((entry) => entry.name === "Challenge");
const fields = challengeType.type.fields.map((field) => field.name);
const expectedFields = [
  "challenge_id",
  "creator",
  "mint",
  "vault",
  "expires_at",
  "prize_amount",
  "clue_uri",
  "status",
  "winner",
  "session",
  "rent_payer",
  "rollback",
  "bump",
];
if (JSON.stringify(fields) !== JSON.stringify(expectedFields)) {
  throw new Error(`Challenge field order ${fields.join(",")} != Option B`);
}

const sessionType = idl.types.find((entry) => entry.name === "Session");
const sessionFields = sessionType.type.fields.map((field) => field.name);
const expectedSession = [
  "challenge_id",
  "creator",
  "status",
  "winner",
  "answer",
  "attempts",
  "attempt_count",
  "bump",
];
if (JSON.stringify(sessionFields) !== JSON.stringify(expectedSession)) {
  throw new Error(`Session field order ${sessionFields.join(",")} drifted`);
}

const names = idl.instructions.map((entry) => entry.name);
for (const required of [
  "initialize_and_delegate",
  "init_permission",
  "set_private",
  "seal_answer",
  "submit_guess",
  "sanitize",
  "undelegate",
  "process_undelegation",
  "finalize",
  "claim",
  "refund",
]) {
  if (!names.includes(required)) throw new Error(`missing instruction ${required}`);
}
for (const forbidden of ["prepare", "install_returned_session", "delegate"]) {
  if (names.includes(forbidden)) throw new Error(`fixture instruction ${forbidden} must not exist`);
}

const refund = idl.instructions.find((entry) => entry.name === "refund");
if (refund.accounts.some((account) => account.name === "session")) {
  throw new Error("refund must not load Session");
}
const claim = idl.instructions.find((entry) => entry.name === "claim");
if (claim.accounts.some((account) => account.name === "session")) {
  throw new Error("claim must not load Session");
}

console.log("layout PASS", idl.address);
