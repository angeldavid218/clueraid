/**
 * Devnet and public-TEE run for the integrated ClueRaid game program.
 *
 * Answers are generated at runtime, stored only in evidence/state.json, and
 * recorded in the report as sha256 hashes. Auth tokens are never written.
 *
 * usage: node client/run.mjs [--resume]
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js");
const spl = require("@solana/spl-token");
const nacl = require("tweetnacl");
const bs58mod = require("bs58");
const sdk = require("@magicblock-labs/ephemeral-rollups-sdk");
const bs58 = bs58mod.default ?? bs58mod;

const {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, ComputeBudgetProgram,
} = web3;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = join(ROOT, "evidence");
const KEYS = join(ROOT, "keys");
mkdirSync(EVIDENCE, { recursive: true });
mkdirSync(KEYS, { recursive: true });

const DEVNET = "https://api.devnet.solana.com";
const TEE = "https://devnet-tee.magicblock.app";
const PROGRAM_ID = new PublicKey("Fwb7CgKHFRRFgbSn9ZYRvgb3J2yc9tnq1M69B7WmhMM2");
const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const TEE_VALIDATOR = new PublicKey("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
const DEFAULT_VALIDATOR = new PublicKey("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");
const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_VAULT = new PublicKey("MagicVau1t999999999999999999999999999999999");
const PERMISSION_PROGRAM = new PublicKey("ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1");
const INSTRUCTIONS = new PublicKey("Sysvar1nstructions1111111111111111111111111");
const CLOCK = new PublicKey("SysvarC1ock11111111111111111111111111111111");
const TOKEN_PROGRAM = spl.TOKEN_PROGRAM_ID;
const ATA_PROGRAM = spl.ASSOCIATED_TOKEN_PROGRAM_ID;
const PRIZE = 1000n;
const DEFAULT_KEY = "11111111111111111111111111111111";
const SESSION_LENGTH = 627;
const STATUS = { 1: "Active", 2: "Settled", 3: "Claimed", 4: "Refunded" };

const idl = JSON.parse(readFileSync(join(ROOT, "target/idl/clueraid.json"), "utf8"));
const IX = Object.fromEntries(idl.instructions.map((entry) => [entry.name, Buffer.from(entry.discriminator)]));
const ERR = Object.fromEntries(idl.errors.map((entry) => [entry.name, entry.code]));
const SESSION_DISCRIMINATOR = Buffer.from(idl.accounts.find((entry) => entry.name === "Session").discriminator);
const CHALLENGE_DISCRIMINATOR = Buffer.from(idl.accounts.find((entry) => entry.name === "Challenge").discriminator);

const devnet = new Connection(DEVNET, "confirmed");
const RUN_FILE = join(EVIDENCE, "run.json");
const STATE_FILE = join(EVIDENCE, "state.json");
const report = existsSync(RUN_FILE)
  ? JSON.parse(readFileSync(RUN_FILE, "utf8"))
  : { programId: PROGRAM_ID.toBase58(), cluster: "devnet", tee: TEE, phases: {}, steps: [], tests: {}, challenges: {} };
const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : { challenges: {} };
const RESUME = process.argv.includes("--resume");

function flush() {
  writeFileSync(RUN_FILE, JSON.stringify(report, null, 2));
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function clean(value) { return String(value).replaceAll(/token=[^&\s"'\\]+/g, "token=REDACTED"); }
function u64(value) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); return b; }
function i64(value) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(value)); return b; }
function pda(seed, id) { return PublicKey.findProgramAddressSync([Buffer.from(seed), u64(id)], PROGRAM_ID); }
function fileLabel(label) { return label.replaceAll(/[^a-z0-9]+/gi, "_").toLowerCase().slice(0, 80); }
function save(name, value) { writeFileSync(join(EVIDENCE, name), JSON.stringify(value, null, 2)); return name; }

function loadKey(name, create) {
  const path = join(KEYS, `${name}.json`);
  if (!existsSync(path)) {
    if (!create) throw new Error(`missing key ${name}`);
    writeFileSync(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  }
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}

const deployer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf8"))),
);

function wallets(create = false) {
  return {
    creator: loadKey("creator", create),
    playerA: loadKey("player-a", create),
    playerB: loadKey("player-b", create),
    stranger: loadKey("stranger", create),
  };
}

async function rpc(url, method, params) {
  let last = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (res.status === 429) {
        last = { error: { message: "http 429" } };
        await sleep(1200 * (attempt + 1));
        continue;
      }
      const text = await res.text();
      try { return JSON.parse(text); } catch {
        return { error: { message: clean(`http ${res.status}: ${text.slice(0, 300)}`) } };
      }
    } catch (error) {
      last = { error: { message: clean(error?.message || error) } };
      await sleep(1000 * (attempt + 1));
    }
  }
  return last;
}

async function clockUnix() {
  const info = await devnet.getAccountInfo(CLOCK);
  if (!info) throw new Error("clock sysvar missing");
  return info.data.readBigInt64LE(32);
}

function anchorError(logs) {
  const lines = Array.isArray(logs) ? logs : [];
  return {
    errorCode: lines.find((line) => line.includes("Error Code:")) || null,
    errorNumber: lines.find((line) => line.includes("Error Number:")) || null,
    custom: lines.find((line) => line.includes("custom program error")) || null,
  };
}

function instruction(name, data, accountMap) {
  const accounts = idl.instructions.find((entry) => entry.name === name).accounts;
  const keys = accounts.map((account) => {
    const pubkey = accountMap[account.name];
    if (!pubkey) throw new Error(`${name} is missing account ${account.name}`);
    return { pubkey, isSigner: Boolean(account.signer), isWritable: Boolean(account.writable) };
  });
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data });
}

function matchedError(row, expect) {
  const code = ERR[expect];
  const hex = code === undefined ? null : `0x${code.toString(16)}`;
  const text = `${row.message || ""} ${JSON.stringify(row.logs || [])} ${JSON.stringify(row.err || "")} ${row.errorCode || ""} ${row.custom || ""}`;
  const matchedByName = text.includes(expect);
  const matchedByCode = Boolean(hex) && (text.includes(hex) || text.includes(`"Custom":${code}`) || text.includes(`Custom(${code})`));
  const ownerFail = expect === "AccountOwnedByWrongProgram" && (text.includes("0xbbf") || text.includes("3007") || text.includes("AccountOwnedByWrongProgram"));
  return { code, hex, matchedByName, matchedByCode, ownerFail, pass: row.ok === false && (matchedByName || matchedByCode || ownerFail || expect === "any-fail") };
}

async function fetchTx(signature) {
  for (let look = 0; look < 16; look += 1) {
    const response = await rpc(DEVNET, "getTransaction", [
      signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 },
    ]);
    if (response?.result) return response.result;
    await sleep(1200);
  }
  return null;
}

async function l1Submit(label, feePayer, ixs, expectOk, extraSigners = [], withBudget = true) {
  if (RESUME) {
    const done = report.steps.find((step) => step.layer === "devnet" && step.label === label && (expectOk ? step.ok : step.pass));
    if (done) { console.log("KEPT L1", label, done.signature); return done; }
  }
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const tx = new Transaction();
    if (withBudget) tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }));
    tx.add(...ixs);
    const { blockhash, lastValidBlockHeight } = await devnet.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = feePayer.publicKey;
    tx.sign(feePayer, ...extraSigners);
    try {
      const signature = await devnet.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
      try {
        await devnet.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
      } catch (confirmError) {
        const text = JSON.stringify(confirmError) + String(confirmError?.message || "");
        if (text.includes("block height exceeded") || text.includes("Blockhash not found")) throw confirmError;
      }
      const fetched = await fetchTx(signature);
      if (!fetched) throw new Error(`transaction ${signature} was not found`);
      const logs = fetched?.meta?.logMessages || [];
      const err = fetched?.meta?.err ?? null;
      const row = {
        layer: "devnet", label, signature, slot: fetched?.slot ?? null, ok: err == null, err,
        ...anchorError(logs), file: save(`tx_l1_${fileLabel(label)}.json`, fetched), logs: logs.slice(0, 60),
      };
      if (expectOk === true) row.pass = row.ok;
      else if (expectOk === false || typeof expectOk === "string") Object.assign(row, matchedError(row, expectOk === false ? "any-fail" : expectOk));
      report.steps.push(row);
      flush();
      console.log(row.ok ? "OK  " : "FAIL", "L1 ", label, signature, row.errorCode || JSON.stringify(row.err));
      if (expectOk === true && !row.ok) throw new Error(`${label} expected success`);
      if (expectOk !== true && row.ok) throw new Error(`${label} expected failure`);
      return row;
    } catch (error) {
      lastError = error;
      const text = String(error?.message || error);
      if (text.includes("expected ")) throw error;
      console.log("RETRY", label, attempt, clean(text).slice(0, 180));
      await sleep(1500 * attempt);
    }
  }
  throw lastError;
}

async function l1SendOnly(label, feePayer, ixs, extraSigners = []) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs);
  const { blockhash, lastValidBlockHeight } = await devnet.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = feePayer.publicKey;
  tx.sign(feePayer, ...extraSigners);
  const signature = await devnet.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
  return { label, signature, blockhash, lastValidBlockHeight, submittedAt: Date.now() };
}

async function confirmSent(sent) {
  try {
    await devnet.confirmTransaction({ signature: sent.signature, blockhash: sent.blockhash, lastValidBlockHeight: sent.lastValidBlockHeight }, "confirmed");
  } catch { /* fetch anyway */ }
  const fetched = await fetchTx(sent.signature);
  const logs = fetched?.meta?.logMessages || [];
  const err = fetched?.meta?.err ?? null;
  const row = {
    layer: "devnet", label: sent.label, signature: sent.signature, slot: fetched?.slot ?? null,
    ok: err == null, err, ...anchorError(logs), file: fetched ? save(`tx_l1_${fileLabel(sent.label)}.json`, fetched) : null,
    logs: logs.slice(0, 40),
  };
  report.steps.push(row);
  flush();
  console.log(row.ok ? "OK  " : "FAIL", "L1 ", sent.label, sent.signature, row.errorCode || JSON.stringify(row.err));
  return row;
}

async function reader(name, keypair) {
  if (!keypair) return { name, url: TEE, connection: new Connection(TEE, "confirmed"), authed: false };
  const { token } = await sdk.getAuthToken(TEE, keypair.publicKey, async (message) => nacl.sign.detached(message, keypair.secretKey));
  const url = `${TEE}?token=${encodeURIComponent(token)}`;
  return { name, url, connection: new Connection(url, "confirmed"), authed: true };
}

async function teeSend(label, entry, feePayer, ixs, expect) {
  if (RESUME) {
    const done = report.steps.find((step) => step.layer === "tee" && step.label === label && step.pass);
    if (done) { console.log("KEPT TEE", label, done.signature); return done; }
  }
  const row = { layer: "tee", label, sender: entry.name, feePayer: feePayer.publicKey.toBase58() };
  try {
    const tx = new Transaction().add(...ixs);
    const { blockhash, lastValidBlockHeight } = await entry.connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = feePayer.publicKey;
    tx.sign(feePayer);
    row.signature = bs58.encode(tx.signature);
    await entry.connection.sendRawTransaction(tx.serialize());
    let status = null;
    try {
      const confirmed = await entry.connection.confirmTransaction({ signature: row.signature, blockhash, lastValidBlockHeight }, "confirmed");
      status = confirmed?.value ?? null;
    } catch (confirmError) {
      row.confirmError = clean(confirmError?.message || confirmError).slice(0, 200);
    }
    if (!status) {
      for (let look = 0; look < 20 && !status; look += 1) {
        const response = await rpc(entry.url, "getSignatureStatuses", [[row.signature], { searchTransactionHistory: true }]);
        status = response?.result?.value?.[0] ?? null;
        if (!status) await sleep(1000);
      }
    }
    if (!status) {
      row.ok = false; row.message = "no status returned for the signature";
    } else {
      row.ok = status.err == null; row.err = status.err ?? null; row.slot = status.slot ?? null;
    }
  } catch (error) {
    row.ok = false;
    row.message = clean(error?.message || error).slice(0, 700);
    const logs = error?.logs || error?.transactionLogs || null;
    row.logs = Array.isArray(logs) ? logs.slice(0, 40) : null;
    Object.assign(row, anchorError(row.logs));
  }
  if (expect === "ok") row.pass = row.ok === true;
  else Object.assign(row, matchedError(row, expect));
  report.steps.push(row);
  flush();
  console.log(row.pass ? "PASS" : "MISS", "TEE", label, row.ok ? row.signature : `${row.errorCode || row.message || JSON.stringify(row.err)}`.slice(0, 240));
  return row;
}

function decodeSession(data) {
  const buffer = Buffer.from(data);
  return {
    discriminatorOk: buffer.subarray(0, 8).equals(SESSION_DISCRIMINATOR),
    challengeId: buffer.readBigUInt64LE(8).toString(),
    creator: new PublicKey(buffer.subarray(16, 48)).toBase58(),
    status: buffer[48],
    winner: new PublicKey(buffer.subarray(49, 81)).toBase58(),
    answerIsZero: buffer.subarray(81, 113).every((byte) => byte === 0),
    attemptCount: buffer[625],
    bump: buffer[626],
  };
}

function decodeChallenge(data) {
  const buffer = Buffer.from(data);
  if (!buffer.subarray(0, 8).equals(CHALLENGE_DISCRIMINATOR)) throw new Error("bad challenge discriminator");
  let offset = 8;
  const challengeId = buffer.readBigUInt64LE(offset); offset += 8;
  const creator = new PublicKey(buffer.subarray(offset, offset + 32)); offset += 32;
  const mint = new PublicKey(buffer.subarray(offset, offset + 32)); offset += 32;
  const vault = new PublicKey(buffer.subarray(offset, offset + 32)); offset += 32;
  const expiresAt = buffer.readBigInt64LE(offset); offset += 8;
  const prize = buffer.readBigUInt64LE(offset); offset += 8;
  const clueLen = buffer.readUInt32LE(offset); offset += 4;
  const clue = buffer.subarray(offset, offset + clueLen).toString("utf8"); offset += clueLen;
  const status = buffer[offset]; offset += 1;
  const winner = new PublicKey(buffer.subarray(offset, offset + 32)); offset += 32;
  const session = new PublicKey(buffer.subarray(offset, offset + 32)); offset += 32;
  const rentPayer = new PublicKey(buffer.subarray(offset, offset + 32)); offset += 32;
  const rollback = buffer[offset]; offset += 1;
  const bump = buffer[offset]; offset += 1;
  return {
    dataLength: buffer.length, serializedEnd: offset, lengthMatches: offset === buffer.length,
    challengeId: challengeId.toString(), creator: creator.toBase58(), mint: mint.toBase58(), vault: vault.toBase58(),
    expiresAt: expiresAt.toString(), prize: prize.toString(), clue, status, statusName: STATUS[status] || String(status),
    winner: winner.toBase58(), session: session.toBase58(), rentPayer: rentPayer.toBase58(), rollback, bump,
  };
}

function markersFor(caseId) {
  const row = state.challenges[caseId];
  return {
    answer: Buffer.from(row.answer, "hex"),
    wrong: Buffer.from(row.wrong, "hex"),
  };
}

function scanAccount(data, caseId) {
  const { answer, wrong } = markersFor(caseId);
  const buffer = Buffer.from(data);
  return { answer: buffer.includes(answer), wrong: buffer.includes(wrong) };
}

async function tokenAmount(address) {
  const info = await devnet.getAccountInfo(address, "confirmed");
  if (!info) return null;
  return spl.unpackAccount(address, info).amount.toString();
}

async function snapshot(caseId, label) {
  const ch = state.challenges[caseId];
  const challengeInfo = await devnet.getAccountInfo(new PublicKey(ch.challenge), "confirmed");
  const sessionInfo = await devnet.getAccountInfo(new PublicKey(ch.session), "confirmed");
  const vaultInfo = await devnet.getAccountInfo(new PublicKey(ch.vault), "confirmed");
  const row = {
    label,
    challengeOwner: challengeInfo?.owner.toBase58() ?? null,
    sessionOwner: sessionInfo?.owner.toBase58() ?? null,
    vaultOwner: vaultInfo?.owner.toBase58() ?? null,
    challenge: challengeInfo ? decodeChallenge(challengeInfo.data) : null,
    session: sessionInfo && sessionInfo.data.length === SESSION_LENGTH ? decodeSession(sessionInfo.data) : null,
    sessionContains: sessionInfo ? scanAccount(sessionInfo.data, caseId) : null,
    challengeContains: challengeInfo ? scanAccount(challengeInfo.data, caseId) : null,
    vaultAmount: vaultInfo ? spl.unpackAccount(new PublicKey(ch.vault), vaultInfo).amount.toString() : null,
    vaultDelegate: vaultInfo ? (spl.unpackAccount(new PublicKey(ch.vault), vaultInfo).delegate?.toBase58() ?? null) : null,
    creatorAmount: await tokenAmount(new PublicKey(ch.creatorAta)),
    winnerAmount: ch.winnerAta ? await tokenAmount(new PublicKey(ch.winnerAta)) : null,
  };
  report.snapshots = report.snapshots || {};
  report.snapshots[`${caseId}:${label}`] = row;
  flush();
  return row;
}

function initAccounts(ch, validator = TEE_VALIDATOR) {
  const session = new PublicKey(ch.session);
  return {
    creator: new PublicKey(ch.creator),
    challenge: new PublicKey(ch.challenge),
    buffer_session: sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(session, PROGRAM_ID),
    delegation_record_session: sdk.delegationRecordPdaFromDelegatedAccount(session),
    delegation_metadata_session: sdk.delegationMetadataPdaFromDelegatedAccount(session),
    session,
    vault_authority: new PublicKey(ch.vaultAuthority),
    creator_token: new PublicKey(ch.creatorAta),
    vault: new PublicKey(ch.vault),
    mint: new PublicKey(state.mint),
    validator,
    token_program: TOKEN_PROGRAM,
    associated_token_program: ATA_PROGRAM,
    system_program: SystemProgram.programId,
    owner_program: PROGRAM_ID,
    delegation_program: DELEGATION_PROGRAM,
  };
}

function initData(ch) {
  const clue = Buffer.from(ch.clue);
  const clueLen = Buffer.alloc(4); clueLen.writeUInt32LE(clue.length);
  return Buffer.concat([IX.initialize_and_delegate, u64(ch.id), i64(ch.expiresAt), u64(PRIZE), clueLen, clue]);
}

function settleAccounts(ch, destinationOwner) {
  return {
    challenge: new PublicKey(ch.challenge),
    vault_authority: new PublicKey(ch.vaultAuthority),
    vault: new PublicKey(ch.vault),
    destination: destinationOwner,
    mint: new PublicKey(state.mint),
    token_program: TOKEN_PROGRAM,
  };
}

async function prepareCase(caseId, expiresOffsetSec, clue) {
  const w = wallets();
  if (!state.challenges[caseId]) {
    const now = await clockUnix();
    const id = (BigInt(Date.now()) * 10n + BigInt(Object.keys(state.challenges).length)).toString();
    const [challenge] = pda("challenge", id);
    const [session, sessionBump] = pda("session", id);
    const [vaultAuthority] = pda("vault", id);
    const vault = spl.getAssociatedTokenAddressSync(new PublicKey(state.mint), vaultAuthority, true);
    state.challenges[caseId] = {
      id, expiresAt: (now + BigInt(expiresOffsetSec)).toString(), clue,
      answer: randomBytes(32).toString("hex"), wrong: randomBytes(32).toString("hex"),
      creator: w.creator.publicKey.toBase58(),
      challenge: challenge.toBase58(), session: session.toBase58(), sessionBump,
      vaultAuthority: vaultAuthority.toBase58(), vault: vault.toBase58(),
      creatorAta: state.creatorAta, winnerAta: state.winnerAta, strangerAta: state.strangerAta,
    };
    flush();
  }
  const ch = state.challenges[caseId];
  report.challenges[caseId] = {
    id: ch.id, challenge: ch.challenge, session: ch.session, vault: ch.vault,
    expiresAt: ch.expiresAt, clue: ch.clue,
    answerSha256: createHash("sha256").update(Buffer.from(ch.answer, "hex")).digest("hex"),
    wrongSha256: createHash("sha256").update(Buffer.from(ch.wrong, "hex")).digest("hex"),
  };
  flush();
  return ch;
}

async function initializeCase(caseId, validator = TEE_VALIDATOR, expectOk = true) {
  const w = wallets();
  const ch = state.challenges[caseId];
  return l1Submit(
    `${caseId} initialize_and_delegate`,
    w.creator,
    [instruction("initialize_and_delegate", initData(ch), initAccounts(ch, validator))],
    expectOk,
  );
}

async function teeReaders() {
  const w = wallets();
  return {
    creator: await reader("creator", w.creator),
    playerA: await reader("playerA", w.playerA),
    playerB: await reader("playerB", w.playerB),
    stranger: await reader("stranger", w.stranger),
  };
}

function permissionIx(name, ch, creator) {
  return instruction(name, IX[name], {
    creator, session: new PublicKey(ch.session), permission: sdk.permissionPdaFromAccount(new PublicKey(ch.session)),
    permission_program: PERMISSION_PROGRAM, magic_vault: MAGIC_VAULT, magic_program: MAGIC_PROGRAM,
  });
}
function sealIx(ch, creator, answer) {
  return instruction("seal_answer", Buffer.concat([IX.seal_answer, answer]), {
    creator, session: new PublicKey(ch.session), permission: sdk.permissionPdaFromAccount(new PublicKey(ch.session)),
    magic_context: MAGIC_CONTEXT, magic_program: MAGIC_PROGRAM,
  });
}
function guessIx(ch, player, guess) {
  return instruction("submit_guess", Buffer.concat([IX.submit_guess, guess]), {
    player, session: new PublicKey(ch.session), magic_context: MAGIC_CONTEXT, magic_program: MAGIC_PROGRAM, instructions: INSTRUCTIONS,
  });
}
function sanitizeIx(ch, payer) {
  return instruction("sanitize", IX.sanitize, {
    payer, session: new PublicKey(ch.session), magic_context: MAGIC_CONTEXT, magic_program: MAGIC_PROGRAM, instructions: INSTRUCTIONS,
  });
}
function undelegateIx(ch, payer) {
  return instruction("undelegate", IX.undelegate, {
    payer, session: new PublicKey(ch.session), magic_program: MAGIC_PROGRAM, magic_context: MAGIC_CONTEXT,
  });
}

async function playToSanitized(caseId, { undelegate = true } = {}) {
  const w = wallets();
  const ch = state.challenges[caseId];
  const list = await teeReaders();
  const markers = markersFor(caseId);
  await teeSend(`${caseId} init_permission`, list.creator, w.creator, [permissionIx("init_permission", ch, w.creator.publicKey)], "ok");
  await teeSend(`${caseId} set_private`, list.creator, w.creator, [permissionIx("set_private", ch, w.creator.publicKey)], "ok");
  await sleep(1200);
  const sealed = await teeSend(`${caseId} seal_answer`, list.creator, w.creator, [sealIx(ch, w.creator.publicKey, markers.answer)], "ok");
  const wrong = await teeSend(`${caseId} wrong guess player A`, list.playerA, w.playerA, [guessIx(ch, w.playerA.publicKey, markers.wrong)], "ok");
  const win = await teeSend(`${caseId} winning guess player B`, list.playerB, w.playerB, [guessIx(ch, w.playerB.publicKey, markers.answer)], "ok");
  const sanitized = await teeSend(`${caseId} sanitize by stranger`, list.stranger, w.stranger, [sanitizeIx(ch, w.stranger.publicKey)], "ok");
  let undelegated = null;
  let returned = null;
  if (undelegate) {
    undelegated = await teeSend(`${caseId} undelegate by player A`, list.playerA, w.playerA, [undelegateIx(ch, w.playerA.publicKey)], "ok");
    const started = Date.now();
    for (let poll = 0; poll < 90; poll += 1) {
      const info = await devnet.getAccountInfo(new PublicKey(ch.session), "confirmed");
      if (info && info.owner.equals(PROGRAM_ID)) {
        returned = { elapsedMs: Date.now() - started, owner: info.owner.toBase58(), decoded: decodeSession(info.data), contains: scanAccount(info.data, caseId) };
        break;
      }
      await sleep(2000);
    }
  }
  return { sealed, wrong, win, sanitized, undelegated, returned };
}

async function waitUntilExpired(caseId) {
  const ch = state.challenges[caseId];
  for (let i = 0; i < 80; i += 1) {
    const now = await clockUnix();
    if (now >= BigInt(ch.expiresAt)) return now.toString();
    await sleep(2000);
  }
  throw new Error(`${caseId} deadline not reached`);
}

async function setup() {
  const w = wallets(true);
  report.versions = {
    solana: execFileSync("solana", ["--version"], { encoding: "utf8" }).trim(),
    node: process.version,
    web3: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@solana/web3.js/package.json"), "utf8")).version,
    sdk: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@magicblock-labs/ephemeral-rollups-sdk/package.json"), "utf8")).version,
  };
  report.wallets = {
    deployer: deployer.publicKey.toBase58(),
    creator: w.creator.publicKey.toBase58(),
    playerA: w.playerA.publicKey.toBase58(),
    playerB: w.playerB.publicKey.toBase58(),
    stranger: w.stranger.publicKey.toBase58(),
  };
  const targets = [[w.creator, 90_000_000], [w.playerA, 4_000_000], [w.playerB, 6_000_000], [w.stranger, 6_000_000]];
  const transfers = [];
  for (const [keypair, lamports] of targets) {
    const balance = await devnet.getBalance(keypair.publicKey);
    if (balance < lamports) transfers.push(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: keypair.publicKey, lamports: lamports - balance }));
  }
  if (transfers.length) await l1Submit("fund test wallets", deployer, transfers, true);

  const mintKey = loadKey("mint", true);
  if (!(await devnet.getAccountInfo(mintKey.publicKey))) {
    await spl.createMint(devnet, w.creator, w.creator.publicKey, null, 0, mintKey);
  }
  state.mint = mintKey.publicKey.toBase58();
  const creatorAta = await spl.getOrCreateAssociatedTokenAccount(devnet, w.creator, mintKey.publicKey, w.creator.publicKey);
  const winnerAta = await spl.getOrCreateAssociatedTokenAccount(devnet, w.creator, mintKey.publicKey, w.playerB.publicKey);
  const strangerAta = await spl.getOrCreateAssociatedTokenAccount(devnet, w.creator, mintKey.publicKey, w.stranger.publicKey);
  state.creatorAta = creatorAta.address.toBase58();
  state.winnerAta = winnerAta.address.toBase58();
  state.strangerAta = strangerAta.address.toBase58();
  const needed = PRIZE * 8n;
  if (creatorAta.amount < needed) {
    await spl.mintTo(devnet, w.creator, mintKey.publicKey, creatorAta.address, w.creator, needed - creatorAta.amount);
  }
  report.mint = { address: state.mint, decimals: 0, creatorAta: state.creatorAta, winnerAta: state.winnerAta };
  report.phases.setup = { finishedAt: new Date().toISOString() };
  flush();
}

async function phaseL1() {
  const w = wallets();
  const bad = await prepareCase("validator", 3600, "m10-bad-validator");
  const rejected = await initializeCase("validator", DEFAULT_VALIDATOR, "WrongValidator");

  const live = await prepareCase("l1", 3600, "m10-l1-gates");
  const init = await initializeCase("l1");
  const after = await snapshot("l1", "after_init");
  const sealL1 = await l1Submit("l1 seal_answer on L1", w.creator, [sealIx(live, w.creator.publicKey, markersFor("l1").answer)], "AccountOwnedByWrongProgram");
  const guessL1 = await l1Submit("l1 submit_guess on L1", w.playerA, [guessIx(live, w.playerA.publicKey, markersFor("l1").wrong)], false, [], false);
  const finalizeL1 = await l1Submit(
    "l1 finalize while delegated",
    w.stranger,
    [instruction("finalize", Buffer.concat([IX.finalize, u64(live.id)]), { payer: w.stranger.publicKey, challenge: new PublicKey(live.challenge), session: new PublicKey(live.session) })],
    "AccountOwnedByWrongProgram",
  );
  const refundEarly = await l1Submit(
    "l1 refund before deadline",
    w.stranger,
    [instruction("refund", Buffer.concat([IX.refund, u64(live.id)]), { payer: w.stranger.publicKey, ...settleAccounts(live, new PublicKey(live.creatorAta)) })],
    "NotExpired",
  );
  report.tests.l1 = {
    defaultValidatorRejected: rejected.pass,
    init: init.ok,
    sessionOwner: after.sessionOwner,
    challengeStatus: after.challenge?.statusName,
    vaultAmount: after.vaultAmount,
    layoutLengthMatches: after.challenge?.lengthMatches,
    sealRejected: sealL1.pass || sealL1.ok === false,
    guessRejected: guessL1.ok === false,
    finalizeWhileDelegatedRejected: finalizeL1.pass || finalizeL1.ok === false,
    refundBeforeDeadlineRejected: refundEarly.pass,
    pass: rejected.pass && init.ok && after.sessionOwner === DELEGATION_PROGRAM.toBase58()
      && after.challenge?.status === 1 && after.vaultAmount === PRIZE.toString()
      && sealL1.ok === false && guessL1.ok === false && finalizeL1.ok === false && refundEarly.pass,
  };
  report.phases.l1 = { finishedAt: new Date().toISOString() };
  flush();
}

async function phaseHappy() {
  const w = wallets();
  const ch = await prepareCase("happy", 3600, "m10-happy");
  if (!(await devnet.getAccountInfo(new PublicKey(ch.challenge)))) await initializeCase("happy");
  const integrity = { ok: false };
  try { await sdk.verifyTeeRpcIntegrity(TEE); integrity.ok = true; } catch (error) { integrity.error = clean(error?.message || error); }
  report.teeIntegrity = integrity;
  const play = await playToSanitized("happy", { undelegate: true });
  const returned = await snapshot("happy", "after_undelegate");
  const teeTx = play.win?.signature
    ? await rpc(DEVNET, "getTransaction", [play.win.signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }])
    : null;
  const finalize = await l1Submit(
    "happy finalize",
    w.stranger,
    [instruction("finalize", Buffer.concat([IX.finalize, u64(ch.id)]), { payer: w.stranger.publicKey, challenge: new PublicKey(ch.challenge), session: new PublicKey(ch.session) })],
    true,
  );
  const afterFinal = await snapshot("happy", "after_finalize");
  const strangerClaim = await l1Submit(
    "happy stranger claim",
    w.stranger,
    [instruction("claim", Buffer.concat([IX.claim, u64(ch.id)]), { winner: w.stranger.publicKey, ...settleAccounts(ch, new PublicKey(ch.strangerAta)) })],
    false,
  );
  const claim = await l1Submit(
    "happy winner claim",
    w.playerB,
    [instruction("claim", Buffer.concat([IX.claim, u64(ch.id)]), { winner: w.playerB.publicKey, ...settleAccounts(ch, new PublicKey(ch.winnerAta)) })],
    true,
  );
  const claimed = await snapshot("happy", "after_claim");
  const claimAgain = await l1Submit(
    "happy claim twice",
    w.playerB,
    [instruction("claim", Buffer.concat([IX.claim, u64(ch.id)]), { winner: w.playerB.publicKey, ...settleAccounts(ch, new PublicKey(ch.winnerAta)) })],
    "NotSettled",
  );
  const refundAfter = await l1Submit(
    "happy refund after claim",
    w.stranger,
    [instruction("refund", Buffer.concat([IX.refund, u64(ch.id)]), { payer: w.stranger.publicKey, ...settleAccounts(ch, new PublicKey(ch.creatorAta)) })],
    "NotActive",
  );
  report.tests.happy = {
    usedRealTee: Boolean(play.returned),
    integrity: integrity.ok,
    returnedOwner: play.returned?.owner ?? returned.sessionOwner,
    answerZero: play.returned?.decoded?.answerIsZero ?? returned.session?.answerIsZero,
    answerAbsent: !(play.returned?.contains?.answer || returned.sessionContains?.answer),
    guessAbsent: !(play.returned?.contains?.wrong || returned.sessionContains?.wrong),
    winner: play.returned?.decoded?.winner ?? returned.session?.winner,
    guessSignatureOnDevnet: Boolean(teeTx?.result),
    finalize: finalize.signature,
    vaultUnchangedByFinalize: afterFinal.vaultAmount === PRIZE.toString(),
    claim: claim.signature,
    claimedStatus: claimed.challenge?.statusName,
    winnerPaid: claimed.winnerAmount,
    strangerClaimRejected: strangerClaim.ok === false,
    secondClaimRejected: claimAgain.pass || claimAgain.ok === false,
    refundAfterClaimRejected: refundAfter.pass,
    pass: Boolean(play.returned) && returned.session?.answerIsZero && !(returned.sessionContains?.answer)
      && finalize.ok && afterFinal.challenge?.status === 2 && afterFinal.vaultAmount === PRIZE.toString()
      && claim.ok && claimed.challenge?.status === 3 && claimed.winnerAmount === PRIZE.toString()
      && strangerClaim.ok === false && claimAgain.ok === false && refundAfter.ok === false,
  };
  report.phases.happy = { finishedAt: new Date().toISOString() };
  flush();
}

async function phaseRefundLateReturn() {
  const w = wallets();
  const ch = await prepareCase("refund", 90, "m10-refund");
  if (!(await devnet.getAccountInfo(new PublicKey(ch.challenge)))) await initializeCase("refund");
  await playToSanitized("refund", { undelegate: false });
  const before = await snapshot("refund", "before_refund");
  await waitUntilExpired("refund");
  const refund = await l1Submit(
    "refund after deadline while session delegated or wiped",
    w.stranger,
    [instruction("refund", Buffer.concat([IX.refund, u64(ch.id)]), { payer: w.stranger.publicKey, ...settleAccounts(ch, new PublicKey(ch.creatorAta)) })],
    true,
  );
  const after = await snapshot("refund", "after_refund");
  const refundAgain = await l1Submit(
    "refund twice",
    w.stranger,
    [instruction("refund", Buffer.concat([IX.refund, u64(ch.id)]), { payer: w.stranger.publicKey, ...settleAccounts(ch, new PublicKey(ch.creatorAta)) })],
    "NotActive",
  );
  const list = await teeReaders();
  const late = await teeSend("refund late undelegate after refund", list.playerA, w.playerA, [undelegateIx(ch, w.playerA.publicKey)], "ok");
  let lateOwner = null;
  for (let poll = 0; poll < 60; poll += 1) {
    const info = await devnet.getAccountInfo(new PublicKey(ch.session), "confirmed");
    if (info && info.owner.equals(PROGRAM_ID)) { lateOwner = info.owner.toBase58(); break; }
    await sleep(2000);
  }
  const lateSnap = await snapshot("refund", "after_late_undelegate");
  const finalizeLate = await l1Submit(
    "finalize after refund",
    w.stranger,
    [instruction("finalize", Buffer.concat([IX.finalize, u64(ch.id)]), { payer: w.stranger.publicKey, challenge: new PublicKey(ch.challenge), session: new PublicKey(ch.session) })],
    lateOwner ? "NotActive" : false,
  );
  const claimLate = await l1Submit(
    "claim after refund",
    w.playerB,
    [instruction("claim", Buffer.concat([IX.claim, u64(ch.id)]), { winner: w.playerB.publicKey, ...settleAccounts(ch, new PublicKey(ch.winnerAta)) })],
    false,
  );
  report.tests.refund = {
    sessionOwnerBeforeRefund: before.sessionOwner,
    refund: refund.signature,
    creatorPaid: after.creatorAmount,
    vaultAfter: after.vaultAmount,
    status: after.challenge?.statusName,
    secondRefundRejected: refundAgain.ok === false,
    lateUndelegate: late.signature,
    lateOwner,
    lateStatus: lateSnap.challenge?.statusName,
    finalizeAfterRefundRejected: finalizeLate.ok === false,
    claimAfterRefundRejected: claimLate.ok === false,
    pass: refund.ok && after.challenge?.status === 4 && after.vaultAmount === "0"
      && refundAgain.ok === false && lateSnap.challenge?.status === 4
      && finalizeLate.ok === false && claimLate.ok === false,
  };
  report.phases.refund = { finishedAt: new Date().toISOString() };
  flush();
}

async function phaseRace(caseId, sendOrder) {
  const w = wallets();
  const ch = await prepareCase(caseId, 120, `m10-${caseId}`);
  if (!(await devnet.getAccountInfo(new PublicKey(ch.challenge)))) await initializeCase(caseId);
  await playToSanitized(caseId, { undelegate: true });
  await waitUntilExpired(caseId);
  const finalizeIx = instruction("finalize", Buffer.concat([IX.finalize, u64(ch.id)]), {
    payer: w.stranger.publicKey, challenge: new PublicKey(ch.challenge), session: new PublicKey(ch.session),
  });
  const refundIx = instruction("refund", Buffer.concat([IX.refund, u64(ch.id)]), {
    payer: w.creator.publicKey, ...settleAccounts(ch, new PublicKey(ch.creatorAta)),
  });
  const first = sendOrder === "finalize-first"
    ? await l1SendOnly(`${caseId} finalize`, w.stranger, [finalizeIx])
    : await l1SendOnly(`${caseId} refund`, w.creator, [refundIx]);
  const second = sendOrder === "finalize-first"
    ? await l1SendOnly(`${caseId} refund`, w.creator, [refundIx])
    : await l1SendOnly(`${caseId} finalize`, w.stranger, [finalizeIx]);
  const a = await confirmSent(first);
  const b = await confirmSent(second);
  const snap = await snapshot(caseId, "after_race");
  const successes = [a, b].filter((row) => row.ok);
  report.tests[caseId] = {
    sendOrder,
    confirmed: [a, b].map((row) => ({ label: row.label, ok: row.ok, slot: row.slot, signature: row.signature, error: row.errorCode || row.err })),
    winnerBySlot: successes.sort((x, y) => (x.slot ?? 0) - (y.slot ?? 0))[0]?.label ?? null,
    status: snap.challenge?.statusName,
    vault: snap.vaultAmount,
    creatorAmount: snap.creatorAmount,
    winnerAmount: snap.winnerAmount,
    pass: successes.length === 1 && (snap.challenge?.status === 2 || snap.challenge?.status === 4),
  };
  if (snap.challenge?.status === 2) {
    const claim = await l1Submit(
      `${caseId} winner claim after finalize won`,
      w.playerB,
      [instruction("claim", Buffer.concat([IX.claim, u64(ch.id)]), { winner: w.playerB.publicKey, ...settleAccounts(ch, new PublicKey(ch.winnerAta)) })],
      true,
    );
    report.tests[caseId].claim = claim.signature;
  }
  flush();
}

async function phaseAdversarial() {
  const w = wallets();
  const happy = state.challenges.happy;
  const l1 = state.challenges.l1;
  const foreignSession = await l1Submit(
    "finalize with foreign session",
    w.stranger,
    [instruction("finalize", Buffer.concat([IX.finalize, u64(l1.id)]), {
      payer: w.stranger.publicKey, challenge: new PublicKey(l1.challenge), session: new PublicKey(happy.session),
    })],
    false,
  );
  const foreignVault = await l1Submit(
    "claim with foreign vault",
    w.playerB,
    [instruction("claim", Buffer.concat([IX.claim, u64(happy.id)]), {
      winner: w.playerB.publicKey,
      challenge: new PublicKey(happy.challenge),
      vault_authority: new PublicKey(happy.vaultAuthority),
      vault: new PublicKey(l1.vault),
      destination: new PublicKey(happy.winnerAta),
      mint: new PublicKey(state.mint),
      token_program: TOKEN_PROGRAM,
    })],
    false,
  );

  const combo = await prepareCase("combo", 3600, "m10-combo");
  if (!(await devnet.getAccountInfo(new PublicKey(combo.challenge)))) await initializeCase("combo");
  await playToSanitized("combo", { undelegate: true });
  await l1Submit(
    "combo finalize",
    w.stranger,
    [instruction("finalize", Buffer.concat([IX.finalize, u64(combo.id)]), { payer: w.stranger.publicKey, challenge: new PublicKey(combo.challenge), session: new PublicKey(combo.session) })],
    true,
  );
  const before = await snapshot("combo", "before_combo");
  const claimIx = instruction("claim", Buffer.concat([IX.claim, u64(combo.id)]), {
    winner: w.playerB.publicKey, ...settleAccounts(combo, new PublicKey(combo.winnerAta)),
  });
  const refundIx = instruction("refund", Buffer.concat([IX.refund, u64(combo.id)]), {
    payer: w.playerB.publicKey, ...settleAccounts(combo, new PublicKey(combo.creatorAta)),
  });
  const comboTx = await l1Submit("combo claim then refund", w.playerB, [claimIx, refundIx], false);
  const afterFail = await snapshot("combo", "after_failed_combo");
  const claimAlone = await l1Submit(
    "combo claim alone",
    w.playerB,
    [claimIx],
    true,
  );
  report.tests.adversarial = {
    foreignSessionRejected: foreignSession.ok === false,
    foreignVaultRejected: foreignVault.ok === false,
    comboReverted: comboTx.ok === false,
    vaultUnchangedByFailedCombo: afterFail.vaultAmount === before.vaultAmount,
    statusUnchangedByFailedCombo: afterFail.challenge?.status === 2,
    laterClaim: claimAlone.signature,
    pass: foreignSession.ok === false && foreignVault.ok === false && comboTx.ok === false
      && afterFail.vaultAmount === before.vaultAmount && afterFail.challenge?.status === 2 && claimAlone.ok,
  };
  report.phases.adversarial = { finishedAt: new Date().toISOString() };
  flush();
}

async function inspectLeaks() {
  const surfaces = [];
  for (const [caseId, ch] of Object.entries(state.challenges)) {
    if (!ch.answer) continue;
    for (const [name, address] of Object.entries({ challenge: ch.challenge, session: ch.session, vault: ch.vault })) {
      const info = await devnet.getAccountInfo(new PublicKey(address), "confirmed");
      if (!info) { surfaces.push({ caseId, name, exists: false }); continue; }
      surfaces.push({ caseId, name, owner: info.owner.toBase58(), contains: scanAccount(info.data, caseId) });
    }
  }
  report.leakScan = surfaces;
  report.tests.confidentiality = {
    anyAnswerOnL1: surfaces.some((row) => row.contains?.answer),
    anyGuessOnL1: surfaces.some((row) => row.contains?.wrong),
    pass: surfaces.every((row) => !row.contains?.answer && !row.contains?.wrong),
  };
  flush();
}

const phase = process.argv.find((arg) => arg.startsWith("--phase="))?.slice(8) || "all";

try {
  if (phase === "all" || phase === "setup") await setup();
  if (phase === "all" || phase === "l1") await phaseL1();
  if (phase === "all" || phase === "happy") await phaseHappy();
  if (phase === "all" || phase === "refund") await phaseRefundLateReturn();
  if (phase === "all" || phase === "race1") await phaseRace("race1", "finalize-first");
  if (phase === "all" || phase === "race2") await phaseRace("race2", "refund-first");
  if (phase === "all" || phase === "adversarial") await phaseAdversarial();
  if (phase === "all" || phase === "inspect") await inspectLeaks();
  report.finishedAt = new Date().toISOString();
  flush();
  console.log("done", JSON.stringify(report.tests, null, 2));
} catch (error) {
  report.failed = clean(error?.stack || error);
  flush();
  console.error(report.failed);
  process.exit(1);
}
