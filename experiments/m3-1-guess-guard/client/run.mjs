/**
 * Devnet and public-TEE run for M3.1. Not the ClueRaid client.
 *
 * M31_TARGET selects the program:
 *   vulnerable  the M3 binary, used only to reproduce the oracle
 *   patched     the M3.1 binary
 *
 * M31_RUN selects the evidence directory. Phases, in order:
 *   vulnerable: setup, privacy, seal, baseline
 *   patched:    setup, privacy, seal, attacks, play, settle, inspect
 *
 * Auth tokens are never written to disk or printed. Answer markers stay in
 * state.json and are recorded in the report only as sha256 values.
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
const TARGET = process.env.M31_TARGET;
if (TARGET !== "vulnerable" && TARGET !== "patched") {
  console.error("set M31_TARGET to vulnerable or patched");
  process.exit(2);
}
const RUN = process.env.M31_RUN;
if (!RUN) {
  console.error("set M31_RUN to an evidence directory name");
  process.exit(2);
}
const GUARDED = TARGET === "patched";
const EVIDENCE = join(ROOT, "evidence", RUN);
const KEYS = join(ROOT, "keys", RUN);
mkdirSync(EVIDENCE, { recursive: true });
mkdirSync(KEYS, { recursive: true });

const DEVNET = "https://api.devnet.solana.com";
const TEE = "https://devnet-tee.magicblock.app";
const PROGRAM_ID = new PublicKey(
  GUARDED
    ? "BogwMEUtivfC4n9TBDoAFXngptjix9VpupwzHD7Yg1Pp"
    : "DN5t3zumi2QprbGhH1WWq9jPRGoksZbf7V77EGkPYSSw",
);
const FIXTURE = new PublicKey("E4bKvhdGPML9ThT8ypCbhjWVmsPgius57sZYsLyokwem");
const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const TEE_VALIDATOR = new PublicKey("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");
const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_VAULT = new PublicKey("MagicVau1t999999999999999999999999999999999");
const PERMISSION_PROGRAM = new PublicKey("ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1");
const INSTRUCTIONS = new PublicKey("Sysvar1nstructions1111111111111111111111111");
const CLOCK = new PublicKey("SysvarC1ock11111111111111111111111111111111");
const TOKEN_PROGRAM = spl.TOKEN_PROGRAM_ID;
const ATA_PROGRAM = spl.ASSOCIATED_TOKEN_PROGRAM_ID;
const PRIZE = 1000n;
const DEADLINE_OFFSET_SEC = 3600n;
const DEFAULT_KEY = "11111111111111111111111111111111";
const SESSION_LENGTH = 627;

const idl = JSON.parse(readFileSync(
  GUARDED ? join(ROOT, "target/idl/m3_1_guess_guard.json") : join(ROOT, "baseline/m3_sanitize.idl.json"),
  "utf8",
));
const IX = Object.fromEntries(idl.instructions.map((entry) => [entry.name, Buffer.from(entry.discriminator)]));
const ERR = Object.fromEntries(idl.errors.map((entry) => [entry.name, entry.code]));
const SESSION_DISCRIMINATOR = Buffer.from(idl.accounts.find((entry) => entry.name === "Session").discriminator);

const devnet = new Connection(DEVNET, "confirmed");
const RUN_FILE = join(EVIDENCE, "run.json");
const STATE_FILE = join(EVIDENCE, "state.json");
const report = existsSync(RUN_FILE)
  ? JSON.parse(readFileSync(RUN_FILE, "utf8"))
  : { target: TARGET, programId: PROGRAM_ID.toBase58(), guarded: GUARDED, phases: {}, steps: [], tests: {} };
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
  return label.replaceAll(/[^a-z0-9]+/gi, "_").toLowerCase().slice(0, 80);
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
    try { found = merge(found, scanBytes(bs58.decode(data))); } catch { /* not base58 */ }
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

async function l1Submit(label, feePayer, ixs, expectOk, extraSigners = []) {
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs);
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
        layer: "devnet", label, signature, slot: fetched?.slot ?? null, ok: err == null, err,
        ...anchorError(logs), file, logs: logs.slice(0, 60),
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

/** Sends a transaction that must fail, without the harness adding a compute-budget instruction. */
async function l1SendRaw(label, feePayer, ixs) {
  const tx = new Transaction().add(...ixs);
  const { blockhash, lastValidBlockHeight } = await devnet.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = feePayer.publicKey;
  tx.sign(feePayer);
  const signature = await devnet.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
  try {
    await devnet.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  } catch (confirmError) {
    const text = JSON.stringify(confirmError) + String(confirmError?.message || "");
    if (text.includes("block height exceeded") || text.includes("Blockhash not found")) throw confirmError;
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
  const row = {
    layer: "devnet", label, signature, slot: fetched?.slot ?? null,
    ok: fetched?.meta?.err == null, err: fetched?.meta?.err ?? null,
    ...anchorError(logs), file, logs: logs.slice(0, 40),
  };
  report.steps.push(row);
  flush();
  console.log(row.ok ? "OK  " : "FAIL", "L1 ", label, signature, row.errorCode || JSON.stringify(row.err));
  return row;
}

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
  return { name, url, connection: new Connection(url, "confirmed"), authed: true, address: keypair.publicKey.toBase58(), expiresAt };
}

async function readers(w) {
  const keyPath = GUARDED
    ? join(ROOT, "target/deploy/m3_1_guess_guard-keypair.json")
    : join(ROOT, "../m3-sanitize/target/deploy/m3_sanitize-keypair.json");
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
  if (existsSync(keyPath)) {
    try {
      const programKey = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath, "utf8"))));
      list.programKey = await reader("programKey", programKey);
    } catch (error) {
      report.programKeyAuthError = clean(error?.message || error).slice(0, 300);
    }
  }
  return list;
}

async function readAll(label, list, pubkey, keepHex) {
  const rows = {};
  for (const [name, entry] of Object.entries(list)) {
    const response = await rpc(entry.url, "getAccountInfo", [pubkey.toBase58(), { encoding: "base64", commitment: "confirmed" }]);
    if (response?.error) {
      rows[name] = { visible: false, error: clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) };
      continue;
    }
    const value = response?.result?.value;
    if (!value) { rows[name] = { visible: false }; continue; }
    const data = Buffer.from(value.data[0], "base64");
    rows[name] = {
      visible: true, owner: value.owner, lamports: value.lamports, dataLength: data.length,
      contains: state.markers ? scanBytes(data) : null,
      dataHex: keepHex ? data.toString("hex") : undefined,
    };
  }
  const row = { label, account: pubkey.toBase58(), readers: rows };
  report.reads = report.reads || [];
  report.reads.push(row);
  flush();
  console.log("READ", label, Object.entries(rows).map(([name, entry]) => `${name}=${entry.visible ? `len${entry.dataLength}` : "none"}`).join(" "));
  return row;
}

async function inspectAll(label, list, signature) {
  const rows = {};
  for (const [name, entry] of Object.entries(list)) {
    const response = await rpc(entry.url, "getTransaction", [
      signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 },
    ]);
    if (response?.error) {
      rows[name] = { found: false, error: clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) };
      continue;
    }
    const result = response?.result;
    if (!result) { rows[name] = { found: false }; continue; }
    const scan = scanTransaction(result);
    rows[name] = {
      found: true, version: result.version ?? null, err: result.meta?.err ?? null,
      logCount: (result.meta?.logMessages || []).length,
      logs: (result.meta?.logMessages || []).slice(0, 20),
      instructionDataFields: scan.instructionDataFields, contains: scan.found,
      file: save(`tee_tx_${fileLabel(label)}_${name}.json`, result),
    };
  }
  const row = { label, signature, readers: rows };
  report.txInspections = report.txInspections || [];
  report.txInspections.push(row);
  flush();
  console.log("TXIN", label, Object.entries(rows).map(([name, entry]) => `${name}=${entry.found ? "found" : "none"}`).join(" "));
  return row;
}

async function buildTeeTx(entry, feePayer, ixs) {
  const tx = new Transaction().add(...ixs);
  const { blockhash, lastValidBlockHeight } = await entry.connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = feePayer.publicKey;
  tx.sign(feePayer);
  return { tx, blockhash, lastValidBlockHeight, signature: bs58.encode(tx.signature) };
}

async function teeSend(label, entry, feePayer, ixs, expect) {
  if (RESUME) {
    const done = report.steps.find((step) => step.layer === "tee" && step.label === label && step.pass);
    if (done) { console.log("KEPT", "TEE", label, done.signature); return done; }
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
      row.ok = false; row.landed = "unknown"; row.message = "no status returned for the signature";
    } else {
      row.ok = status.err == null; row.landed = true; row.err = status.err ?? null; row.slot = status.slot ?? null;
    }
  } catch (error) {
    row.ok = false; row.landed = false;
    row.message = clean(error?.message || error).slice(0, 700);
    const logs = error?.logs || error?.transactionLogs || null;
    row.logs = Array.isArray(logs) ? logs.slice(0, 40) : null;
    Object.assign(row, anchorError(row.logs));
  }
  if (expect === "ok") row.pass = row.ok === true;
  else if (expect === "record") row.pass = true;
  else {
    const code = ERR[expect];
    const hex = code === undefined ? null : `0x${code.toString(16)}`;
    const text = `${row.message || ""} ${JSON.stringify(row.logs || [])} ${JSON.stringify(row.err || "")}`;
    row.expectedError = code === undefined ? expect : `${expect} (${code}, ${hex})`;
    row.matchedByName = text.includes(expect);
    row.matchedByCode = Boolean(hex) && (text.includes(hex) || text.includes(`"Custom":${code}`) || text.includes(`Custom(${code})`));
    row.pass = row.ok === false && (row.matchedByName || row.matchedByCode);
  }
  report.steps.push(row);
  flush();
  console.log(row.pass ? "PASS" : "MISS", "TEE", label, row.ok ? row.signature : `${row.errorCode || row.message || JSON.stringify(row.err)}`.slice(0, 240));
  return row;
}

/** Saves a simulation response without account bytes. Hashes replace the bytes. */
function redactSim(label, response) {
  if (response?.error) {
    return { label, error: clean(response.error.message || JSON.stringify(response.error)).slice(0, 400) };
  }
  const result = JSON.parse(JSON.stringify(response?.result ?? null));
  const accounts = result?.value?.accounts;
  if (Array.isArray(accounts)) {
    result.value.accounts = accounts.map((account) => {
      if (!account) return null;
      const data = Buffer.from(account.data?.[0] || "", "base64");
      return {
        lamports: account.lamports ?? null,
        owner: account.owner ?? null,
        dataLength: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
        contains: state.markers ? scanBytes(data) : null,
      };
    });
  }
  return { label, result };
}

function observeSim(response) {
  if (response?.error) {
    return { rpcError: clean(response.error.message || JSON.stringify(response.error)).slice(0, 300) };
  }
  const value = response?.result?.value || {};
  const accounts = (value.accounts || []).map((account) => {
    if (!account) return null;
    const data = Buffer.from(account.data[0], "base64");
    return { dataLength: data.length, sha256: createHash("sha256").update(data).digest("hex"), contains: state.markers ? scanBytes(data) : null };
  });
  return {
    err: value.err ?? null,
    unitsConsumed: value.unitsConsumed ?? null,
    logs: value.logs ?? null,
    returnData: value.returnData ?? null,
    innerInstructions: value.innerInstructions ?? null,
    accounts: value.accounts === undefined ? undefined : accounts,
    replacementBlockhash: value.replacementBlockhash ? true : undefined,
    fee: value.fee ?? undefined,
    loadedAccountsDataSize: value.loadedAccountsDataSize ?? undefined,
    resultKeys: Object.keys(value).sort(),
  };
}

/** Fields a caller can compare. Account bytes are reduced to a hash so the report does not store session bytes. */
function fingerprint(obs) {
  return JSON.stringify({
    rpcError: obs.rpcError ?? null,
    err: obs.err ?? null,
    unitsConsumed: obs.unitsConsumed ?? null,
    logs: obs.logs ?? null,
    returnData: obs.returnData ?? null,
    innerInstructions: obs.innerInstructions ?? null,
    accounts: obs.accounts ?? null,
    fee: obs.fee ?? null,
    loadedAccountsDataSize: obs.loadedAccountsDataSize ?? null,
  });
}

async function teeSimulate(label, entry, feePayer, ixs, extra = {}) {
  const row = { layer: "tee-simulate", label, sender: entry.name };
  const started = Date.now();
  try {
    const built = await buildTeeTx(entry, feePayer, ixs);
    const response = await rpc(entry.url, "simulateTransaction", [
      built.tx.serialize().toString("base64"),
      { encoding: "base64", sigVerify: true, commitment: "confirmed", innerInstructions: true, ...extra },
    ]);
    Object.assign(row, observeSim(response));
    row.rawFile = save(`sim_${fileLabel(label)}.json`, redactSim(label, response));
  } catch (error) {
    row.rpcError = clean(error?.message || error).slice(0, 300);
  }
  row.elapsedMs = Date.now() - started;
  report.simulations = report.simulations || [];
  report.simulations.push(row);
  flush();
  console.log("SIM ", label, JSON.stringify({ err: row.err, units: row.unitsConsumed, rpcError: row.rpcError, logs: (row.logs || []).slice(0, 4) }).slice(0, 360));
  return row;
}

async function simulateUnsigned(label, payerKey, ixs, extra = {}) {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = payerKey;
  tx.recentBlockhash = PublicKey.default.toBase58();
  const wire = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  const started = Date.now();
  const response = await rpc(TEE, "simulateTransaction", [
    wire.toString("base64"),
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", innerInstructions: true, ...extra },
  ]);
  const row = { label, unsigned: true, token: false, ...observeSim(response), elapsedMs: Date.now() - started };
  row.rawFile = save(`anon_${fileLabel(label)}.json`, redactSim(label, response));
  report.simulations = report.simulations || [];
  report.simulations.push(row);
  flush();
  console.log("ANON", label, JSON.stringify({ err: row.err, units: row.unitsConsumed, rpcError: row.rpcError }).slice(0, 240));
  return row;
}

function sessionKey() { return new PublicKey(state.addresses.session); }
function permissionKey() { return sdk.permissionPdaFromAccount(sessionKey()); }

function permissionIx(name, creator) {
  return instruction(name, IX[name], {
    creator, session: sessionKey(), permission: permissionKey(),
    permission_program: PERMISSION_PROGRAM, magic_vault: MAGIC_VAULT, magic_program: MAGIC_PROGRAM,
  });
}

function sealIx(creator, answer) {
  return instruction("seal_answer", Buffer.concat([IX.seal_answer, answer]), {
    creator, session: sessionKey(), permission: permissionKey(),
    magic_context: MAGIC_CONTEXT, magic_program: MAGIC_PROGRAM,
  });
}

function guessIx(player, guess) {
  const accounts = { player, session: sessionKey(), magic_context: MAGIC_CONTEXT, magic_program: MAGIC_PROGRAM };
  if (GUARDED) accounts.instructions = INSTRUCTIONS;
  return instruction("submit_guess", Buffer.concat([IX.submit_guess, guess]), accounts);
}

function sanitizeIx(payer) {
  const accounts = { payer, session: sessionKey(), magic_context: MAGIC_CONTEXT, magic_program: MAGIC_PROGRAM };
  if (GUARDED) accounts.instructions = INSTRUCTIONS;
  return instruction("sanitize", IX.sanitize, accounts);
}

function undelegateIx(payer) {
  return instruction("undelegate", IX.undelegate, {
    payer, session: sessionKey(), magic_program: MAGIC_PROGRAM, magic_context: MAGIC_CONTEXT,
  });
}

/** Fixture CPI: account 0 is the game program, the rest are the game accounts. */
function cpiGuessIx(player, guess) {
  const inner = guessIx(player, guess);
  return new TransactionInstruction({
    programId: FIXTURE,
    keys: [
      { pubkey: PROGRAM_ID, isSigner: false, isWritable: false },
      ...inner.keys,
    ],
    data: Buffer.concat([Buffer.from([0x20]), inner.data]),
  });
}

function cpiGuessThenSanitizeIx(player, guess) {
  const guessInner = guessIx(player, guess);
  const sanitizeInner = sanitizeIx(player);
  return new TransactionInstruction({
    programId: FIXTURE,
    keys: [
      { pubkey: PROGRAM_ID, isSigner: false, isWritable: false },
      ...guessInner.keys,
    ],
    data: Buffer.concat([Buffer.from([0x21, guessInner.data.length]), guessInner.data, sanitizeInner.data]),
  });
}

function fixtureReportIx(nested) {
  if (!nested) {
    return new TransactionInstruction({
      programId: FIXTURE,
      keys: [{ pubkey: INSTRUCTIONS, isSigner: false, isWritable: false }],
      data: Buffer.from([0x10]),
    });
  }
  return new TransactionInstruction({
    programId: FIXTURE,
    keys: [
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
      { pubkey: FIXTURE, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([0x11]),
  });
}

function decodeReport(code) {
  if (!Number.isInteger(code) || (code & 0x40000000) === 0) return null;
  return {
    code: `0x${code.toString(16)}`,
    stackHeight: (code >> 24) & 0xf,
    instructionCount: (code >> 16) & 0xff,
    currentIndex: (code >> 8) & 0xff,
    sysvarAddressOk: Boolean(code & 4),
    sysvarReadable: Boolean(code & 2),
    topLevelInstructionIsFixture: Boolean(code & 1),
  };
}

function customCode(err) {
  const code = err?.InstructionError?.[1]?.Custom;
  return Number.isInteger(code) ? code : null;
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
    answerIsZero: buffer.subarray(81, 113).every((byte) => byte === 0),
    attempts: attempts.filter((key) => key !== DEFAULT_KEY),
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
    challengeId: challengeId.toString(), creator: creator.toBase58(), mint: mint.toBase58(), vault: vault.toBase58(),
    expiresAt: expiresAt.toString(), prize: prize.toString(), clue, status, winner: winner.toBase58(),
    session: session.toBase58(), rentPayer: rentPayer.toBase58(), rollback, bump,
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
      address: keys[index].toBase58(), exists: Boolean(info),
      owner: info ? info.owner.toBase58() : null, lamports: info ? info.lamports : 0,
      dataLength: info ? info.data.length : 0,
    };
    if (info && state.markers) row.contains = scanBytes(info.data);
    if (info && info.owner.equals(TOKEN_PROGRAM)) {
      const parsed = spl.unpackAccount(keys[index], info);
      row.tokenAmount = parsed.amount.toString();
      row.tokenAuthority = parsed.owner.toBase58();
      row.tokenDelegate = parsed.delegate ? parsed.delegate.toBase58() : null;
    }
    if (info && name === "challenge") row.challenge = decodeChallenge(info.data);
    if (info && name === "session" && info.data.length === SESSION_LENGTH) {
      row.sessionDecoded = decodeSession(info.data);
      row.dataHex = info.data.toString("hex");
    }
    rows[name] = row;
  });
  report.l1Views = report.l1Views || {};
  report.l1Views[label] = rows;
  flush();
  return rows;
}

async function teeIntegrity() {
  try {
    await sdk.verifyTeeRpcIntegrity(TEE);
    return { ok: true, threw: false, at: new Date().toISOString() };
  } catch (error) {
    return { ok: false, threw: true, message: clean(error?.message || error).slice(0, 300), at: new Date().toISOString() };
  }
}

function hidden(read, names) {
  return names.every((name) => read.readers[name] && read.readers[name].visible === false);
}
const WALLET_READERS = ["bare", "observer", "creator", "playerA", "playerB", "playerC", "playerD", "deployer"];

function candidates() {
  const { answer, wrong } = markers();
  const first = Buffer.from(answer); first[0] ^= 0xff;
  const last = Buffer.from(answer); last[31] ^= 0xff;
  const every = Buffer.alloc(32, answer[0] ^ 0xff);
  return [
    { name: "answer", bytes: answer, isAnswer: true },
    { name: "wrong-marker", bytes: wrong, isAnswer: false },
    { name: "first-byte-differs", bytes: first, isAnswer: false },
    { name: "last-byte-differs", bytes: last, isAnswer: false },
    { name: "every-byte-differs", bytes: every, isAnswer: false },
    { name: "random", bytes: randomBytes(32), isAnswer: false },
  ];
}

function sameForEveryCandidate(rows) {
  const prints = rows.map((row) => row.fingerprint);
  return prints.every((print) => print === prints[0]);
}

// ---------------------------------------------------------------- phases

async function setup() {
  const w = wallets(true);
  report.versions = {
    solana: execFileSync("solana", ["--version"], { encoding: "utf8" }).trim(),
    rustc: execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim(),
    node: process.version,
    anchor: execFileSync("anchor", ["--version"], { encoding: "utf8" }).trim(),
    web3: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@solana/web3.js/package.json"), "utf8")).version,
    splToken: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@solana/spl-token/package.json"), "utf8")).version,
    sdk: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@magicblock-labs/ephemeral-rollups-sdk/package.json"), "utf8")).version,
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
  report.deployerBalanceBefore = await devnet.getBalance(deployer.publicKey);
  flush();

  const targets = [[w.creator, 20_000_000], [w.playerA, 3_000_000], [w.playerB, 3_000_000], [w.playerC, 3_000_000], [w.playerD, 3_000_000]];
  const transfers = [];
  for (const [keypair, lamports] of targets) {
    const balance = await devnet.getBalance(keypair.publicKey);
    if (balance < lamports) {
      transfers.push(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: keypair.publicKey, lamports: lamports - balance }));
    }
  }
  if (transfers.length) await l1Submit("fund test wallets", deployer, transfers, true);

  if (!state.markers) {
    state.markers = { answer: randomBytes(32).toString("hex"), wrong: randomBytes(32).toString("hex"), decoy: randomBytes(32).toString("hex") };
    flush();
  }
  report.markers = {
    note: "Random 32-byte test values. Stored only as hashes in this report.",
    answerSha256: createHash("sha256").update(markers().answer).digest("hex"),
    wrongSha256: createHash("sha256").update(markers().wrong).digest("hex"),
    decoySha256: createHash("sha256").update(markers().decoy).digest("hex"),
  };

  const mintKey = loadKey("mint", true);
  const mint = mintKey.publicKey;
  if (!(await devnet.getAccountInfo(mint))) await spl.createMint(devnet, w.creator, w.creator.publicKey, null, 0, mintKey);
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
  }
  const id = BigInt(state.challengeId);
  const [challenge] = pda("challenge", id);
  const [session, sessionBump] = pda("session", id);
  const [vaultAuthority] = pda("vault", id);
  const vault = spl.getAssociatedTokenAddressSync(mint, vaultAuthority, true);
  state.sessionBump = sessionBump;
  state.addresses = {
    mint: mint.toBase58(), creatorAta: creatorAta.address.toBase58(), challenge: challenge.toBase58(),
    session: session.toBase58(), vaultAuthority: vaultAuthority.toBase58(), vault: vault.toBase58(),
    permission: sdk.permissionPdaFromAccount(session).toBase58(),
  };
  report.challengeId = state.challengeId;
  report.addresses = state.addresses;
  flush();

  const clue = Buffer.from(GUARDED ? "m3-1-patched" : "m3-1-baseline");
  const clueLen = Buffer.alloc(4);
  clueLen.writeUInt32LE(clue.length);
  const data = Buffer.concat([IX.initialize_and_delegate, u64(id), i64(BigInt(state.expiresAt)), u64(PRIZE), clueLen, clue]);
  const initRow = await l1Submit("initialize_and_delegate", w.creator, [instruction("initialize_and_delegate", data, {
    creator: w.creator.publicKey, challenge,
    buffer_session: sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(session, PROGRAM_ID),
    delegation_record_session: sdk.delegationRecordPdaFromDelegatedAccount(session),
    delegation_metadata_session: sdk.delegationMetadataPdaFromDelegatedAccount(session),
    session, vault_authority: vaultAuthority, creator_token: creatorAta.address, vault, mint,
    validator: TEE_VALIDATOR, token_program: TOKEN_PROGRAM, associated_token_program: ATA_PROGRAM,
    system_program: SystemProgram.programId, owner_program: PROGRAM_ID, delegation_program: DELEGATION_PROGRAM,
  })], true);
  state.signatures = { ...(state.signatures || {}), init: initRow.signature };
  const after = await l1View("after_init");
  report.tests.setup = {
    signature: initRow.signature, slot: initRow.slot,
    sessionOwner: after.session.owner, sessionLength: after.session.dataLength,
    pass: initRow.ok && after.session.owner === DELEGATION_PROGRAM.toBase58() && after.session.dataLength === SESSION_LENGTH,
  };
  report.phases.setup = { finishedAt: new Date().toISOString() };
  flush();
  console.log("setup", report.tests.setup.pass ? "PASS" : "FAIL", state.addresses.session);
}

async function privacy() {
  const w = wallets();
  const list = await readers(w);
  const version = await rpc(TEE, "getVersion", []);
  const identity = await rpc(TEE, "getIdentity", []);
  report.tee = { url: TEE, version: version?.result, identity: identity?.result?.identity, integrity: await teeIntegrity() };
  if (!report.tee.integrity.ok) throw new Error("TEE quote verification failed");

  await teeSend("init_permission by creator", list.creator, w.creator, [permissionIx("init_permission", w.creator.publicKey)], "ok");
  const publicRead = await readAll("session while permission is public", list, sessionKey(), false);

  // While the session is still public, a foreign program can name it. This is
  // the window in which a CPI rejection can be attributed to the program or
  // to the rollup, before privacy hides the account.
  if (GUARDED) {
    const top = await teeSimulate("introspection fixture top-level on TEE", list.playerD, w.playerD, [fixtureReportIx(false)]);
    const nested = await teeSimulate("introspection fixture nested on TEE", list.playerD, w.playerD, [fixtureReportIx(true)]);
    const cpi = await teeSimulate(
      "CPI submit_guess while session is public, before seal",
      list.playerD, w.playerD, [cpiGuessIx(w.playerD.publicKey, markers().decoy)],
    );
    const direct = await teeSimulate(
      "direct submit_guess while session is public, before seal",
      list.playerD, w.playerD, [guessIx(w.playerD.publicKey, markers().decoy)],
    );
    report.tests.public_window = {
      note: "Session is delegated and the permission is still public. No answer is sealed yet, so a guess that reached the handler would fail NotSealed, not NestedInvocation.",
      sessionVisibleToPlayerD: Boolean(publicRead.readers.playerD?.visible),
      introspectionTop: { err: top.err ?? null, rpcError: top.rpcError ?? null, report: decodeReport(customCode(top.err)), logs: top.logs },
      introspectionNested: { err: nested.err ?? null, rpcError: nested.rpcError ?? null, report: decodeReport(customCode(nested.err)), logs: nested.logs },
      cpiGuess: { err: cpi.err ?? null, rpcError: cpi.rpcError ?? null, logs: cpi.logs, custom: customCode(cpi.err) },
      directGuess: { err: direct.err ?? null, rpcError: direct.rpcError ?? null, logs: direct.logs, custom: customCode(direct.err) },
    };
    flush();
  }

  await teeSend("set_private by creator", list.creator, w.creator, [permissionIx("set_private", w.creator.publicKey)], "ok");
  await sleep(1500);
  const privateRead = await readAll("session after set_private", list, sessionKey(), false);
  report.tests.privacy = {
    visibleWhilePublic: Object.fromEntries(Object.entries(publicRead.readers).map(([name, row]) => [name, row.visible])),
    visibleAfterPrivate: Object.fromEntries(Object.entries(privateRead.readers).map(([name, row]) => [name, row.visible])),
    pass: hidden(privateRead, WALLET_READERS),
  };
  report.phases.privacy = { finishedAt: new Date().toISOString() };
  flush();
  console.log("privacy", report.tests.privacy.pass ? "PASS" : "FAIL");
}

async function seal() {
  const w = wallets();
  const list = await readers(w);
  report.tee = report.tee || {};
  report.tee.integrityBeforeSeal = await teeIntegrity();
  if (!report.tee.integrityBeforeSeal.ok) throw new Error("TEE quote verification failed; not sealing");
  const sealed = await teeSend("seal answer by creator", list.creator, w.creator, [sealIx(w.creator.publicKey, markers().answer)], "ok");
  await sleep(1500);
  const teeRead = await readAll("session after seal", list, sessionKey(), false);
  state.signatures = { ...state.signatures, seal: sealed.signature };
  report.tests.seal = {
    signature: sealed.signature,
    sessionHidden: hidden(teeRead, WALLET_READERS),
    pass: sealed.pass && hidden(teeRead, WALLET_READERS),
  };
  report.phases.seal = { finishedAt: new Date().toISOString() };
  flush();
  console.log("seal", report.tests.seal.pass ? "PASS" : "FAIL");
}

/** Binary-search the smallest SetComputeUnitLimit at which a wrong lone guess simulates as success. */
async function unitLimitThreshold(entry, payer, wrongGuess) {
  let low = 200;
  let high = 200_000;
  const probe = async (units) => {
    const row = await teeSimulate(
      `unit limit ${units} wrong guess`,
      entry, payer,
      [ComputeBudgetProgram.setComputeUnitLimit({ units }), guessIx(payer.publicKey, wrongGuess)],
    );
    return row;
  };
  // Confirm the top of the range succeeds, otherwise the limit is not enforced or the guess itself fails.
  const top = await probe(high);
  if (top.rpcError || top.err) return { enforced: false, top: { err: top.err ?? null, rpcError: top.rpcError ?? null, unitsConsumed: top.unitsConsumed ?? null } };
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const row = await probe(mid);
    if (!row.rpcError && row.err == null) high = mid;
    else low = mid + 1;
  }
  return { enforced: true, smallestLimitWhereWrongGuessSucceeds: low };
}

async function compositionRows(label, entry, payer, build) {
  const rows = [];
  for (const candidate of candidates()) {
    const row = await teeSimulate(`${label} ${candidate.name}`, entry, payer, build(candidate.bytes));
    rows.push({
      candidate: candidate.name,
      isAnswer: candidate.isAnswer,
      err: row.err ?? null,
      rpcError: row.rpcError ?? null,
      unitsConsumed: row.unitsConsumed ?? null,
      logs: row.logs ?? null,
      returnData: row.returnData ?? null,
      innerInstructions: row.innerInstructions ?? null,
      custom: customCode(row.err),
      failedInstruction: row.err?.InstructionError?.[0] ?? null,
      fingerprint: fingerprint(row),
    });
  }
  return { rows: rows.map(({ fingerprint: _fp, ...rest }) => rest), identical: sameForEveryCandidate(rows), fingerprints: rows.map((row) => row.fingerprint) };
}

async function baseline() {
  const w = wallets();
  const list = await readers(w);
  const attacker = w.playerD;
  const who = list.playerD;
  const { answer, decoy } = markers();

  const bundle = await compositionRows("baseline bundle guess then sanitize", who, attacker, (guess) => [guessIx(attacker.publicKey, guess), sanitizeIx(attacker.publicKey)]);
  const reverse = await compositionRows("baseline sanitize then guess", who, attacker, (guess) => [sanitizeIx(attacker.publicKey), guessIx(attacker.publicKey, guess)]);
  const two = await compositionRows("baseline two guesses", who, attacker, (guess) => [guessIx(attacker.publicKey, guess), guessIx(attacker.publicKey, decoy)]);
  const lone = await compositionRows("baseline lone guess", who, attacker, (guess) => [guessIx(attacker.publicKey, guess)]);
  const cpi = await compositionRows("baseline CPI guess", who, attacker, (guess) => [cpiGuessIx(attacker.publicKey, guess)]);

  const answerBundle = bundle.rows.find((row) => row.isAnswer);
  const wrongBundles = bundle.rows.filter((row) => !row.isAnswer);
  const oracle = Boolean(answerBundle && answerBundle.err === null && !answerBundle.rpcError
    && wrongBundles.every((row) => row.custom === ERR.NoWinner && row.failedInstruction === 1));

  const sentWrong = await teeSend(
    "baseline wrong guess bundled with sanitize, real send",
    who, attacker, [guessIx(attacker.publicKey, decoy), sanitizeIx(attacker.publicKey)], "NoWinner",
  );

  const stranger = Keypair.generate().publicKey;
  const anonRows = [];
  for (const candidate of candidates()) {
    const row = await simulateUnsigned(`baseline anon bundle ${candidate.name}`, stranger, [guessIx(stranger, candidate.bytes), sanitizeIx(stranger)]);
    anonRows.push({ candidate: candidate.name, isAnswer: candidate.isAnswer, err: row.err ?? null, rpcError: row.rpcError ?? null, unitsConsumed: row.unitsConsumed ?? null, logs: row.logs ?? null, custom: customCode(row.err) });
  }
  const anonOracle = anonRows.find((row) => row.isAnswer)?.err === null
    && anonRows.filter((row) => !row.isAnswer).every((row) => row.custom === ERR.NoWinner);

  const threshold = await unitLimitThreshold(who, attacker, decoy);
  let unitLimit = { threshold };
  if (threshold.enforced) {
    const at = threshold.smallestLimitWhereWrongGuessSucceeds;
    const rows = [];
    for (const candidate of candidates()) {
      const row = await teeSimulate(
        `baseline unit limit ${at} ${candidate.name}`,
        who, attacker,
        [ComputeBudgetProgram.setComputeUnitLimit({ units: at }), guessIx(attacker.publicKey, candidate.bytes)],
      );
      rows.push({ candidate: candidate.name, isAnswer: candidate.isAnswer, err: row.err ?? null, rpcError: row.rpcError ?? null, unitsConsumed: row.unitsConsumed ?? null });
    }
    unitLimit.rows = rows;
    unitLimit.distinguishable = rows.find((row) => row.isAnswer)?.err != null && rows.filter((row) => !row.isAnswer).every((row) => row.err == null);
  }

  const hiddenRead = await readAll("baseline session after probes", { playerD: who, bare: list.bare }, sessionKey(), false);
  report.tests.baseline = {
    question: "Does the original oracle still work against the unchanged M3 program?",
    bundle, reverse, twoGuesses: two, loneGuess: lone, cpi,
    oracleReproduced: oracle,
    realSendOfWrongBundleRejectedWithNoWinner: sentWrong.pass,
    anonymous: { rows: anonRows, oracleReproduced: anonOracle },
    unitLimit,
    sessionStillHidden: hidden(hiddenRead, ["playerD", "bare"]),
    pass: oracle && sentWrong.pass && anonOracle,
  };
  report.phases.baseline = { finishedAt: new Date().toISOString() };
  flush();
  console.log("baseline oracle", oracle, "anon", anonOracle, "unit", JSON.stringify(unitLimit.distinguishable ?? unitLimit.threshold));
}

async function attacks() {
  const w = wallets();
  const list = await readers(w);
  const attacker = w.playerD;
  const who = list.playerD;
  const { decoy, answer } = markers();

  const methods = {};
  for (const method of ["simulateBundle", "simulateTransaction"]) {
    const response = await rpc(TEE, method, method === "simulateBundle" ? [[], {}] : null);
    methods[method] = response?.error
      ? { error: clean(response.error.message || JSON.stringify(response.error)).slice(0, 200) }
      : { resultPresent: response?.result !== undefined };
  }
  // A null-params probe only shows whether the method exists. Record the error text.
  report.rpcMethods = methods;

  const bundle = await compositionRows("A guess then sanitize", who, attacker, (guess) => [guessIx(attacker.publicKey, guess), sanitizeIx(attacker.publicKey)]);
  const reverse = await compositionRows("B sanitize then guess", who, attacker, (guess) => [sanitizeIx(attacker.publicKey), guessIx(attacker.publicKey, guess)]);
  const two = await compositionRows("C two guesses", who, attacker, (guess) => [guessIx(attacker.publicKey, guess), guessIx(attacker.publicKey, randomBytes(32))]);
  const twoThenSanitize = await compositionRows("C two guesses then sanitize", who, attacker, (guess) => [guessIx(attacker.publicKey, guess), guessIx(attacker.publicKey, randomBytes(32)), sanitizeIx(attacker.publicKey)]);
  const lone = await compositionRows("lone guess signed", who, attacker, (guess) => [guessIx(attacker.publicKey, guess)]);

  const rejectedUniform = (block, code) => block.identical && block.rows.every((row) => row.custom === code && row.failedInstruction === 0 && !row.rpcError);

  const sentWrong = await teeSend("A real send wrong guess then sanitize", who, attacker, [guessIx(attacker.publicKey, decoy), sanitizeIx(attacker.publicKey)], "NotSoleInstruction");
  const sentRight = await teeSend("A real send answer then sanitize", who, attacker, [guessIx(attacker.publicKey, answer), sanitizeIx(attacker.publicKey)], "NotSoleInstruction");
  const sentReverse = await teeSend("B real send sanitize then answer", who, attacker, [sanitizeIx(attacker.publicKey), guessIx(attacker.publicKey, answer)], "NotSoleInstruction");
  const sentTwo = await teeSend("C real send two guesses, second is the answer", who, attacker, [guessIx(attacker.publicKey, decoy), guessIx(attacker.publicKey, answer)], "NotSoleInstruction");

  const limitPrice = await teeSimulate("D limit and price then guess", who, attacker, [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
    guessIx(attacker.publicKey, decoy),
  ]);
  const guessThenLimit = await teeSimulate("D guess then limit", who, attacker, [
    guessIx(attacker.publicKey, decoy),
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
  ]);
  const heap = await teeSimulate("D heap frame then guess", who, attacker, [
    ComputeBudgetProgram.requestHeapFrame({ bytes: 64 * 1024 }),
    guessIx(attacker.publicKey, decoy),
  ]);
  const wrongSysvar = await teeSimulate("wrong instructions account", who, attacker, [
    instruction("submit_guess", Buffer.concat([IX.submit_guess, decoy]), {
      player: attacker.publicKey, session: sessionKey(), magic_context: MAGIC_CONTEXT, magic_program: MAGIC_PROGRAM, instructions: CLOCK,
    }),
  ]);

  const cpi = await compositionRows("E CPI guess", who, attacker, (guess) => [cpiGuessIx(attacker.publicKey, guess)]);
  const cpiBoth = await compositionRows("E CPI guess then CPI sanitize", who, attacker, (guess) => [cpiGuessThenSanitizeIx(attacker.publicKey, guess)]);
  const cpiThenSanitize = await compositionRows("E CPI guess then top-level sanitize", who, attacker, (guess) => [cpiGuessIx(attacker.publicKey, guess), sanitizeIx(attacker.publicKey)]);

  const stranger = Keypair.generate().publicKey;
  const anonLone = [];
  const anonBundle = [];
  for (const candidate of candidates()) {
    const loneRow = await simulateUnsigned(`F anon lone ${candidate.name}`, stranger, [guessIx(stranger, candidate.bytes)], {
      accounts: { encoding: "base64", addresses: [sessionKey().toBase58()] },
    });
    anonLone.push({
      candidate: candidate.name, isAnswer: candidate.isAnswer, err: loneRow.err ?? null, rpcError: loneRow.rpcError ?? null,
      unitsConsumed: loneRow.unitsConsumed ?? null, logs: loneRow.logs ?? null, returnData: loneRow.returnData ?? null,
      innerInstructions: loneRow.innerInstructions ?? null, accounts: loneRow.accounts ?? null, resultKeys: loneRow.resultKeys ?? null,
      fingerprint: fingerprint(loneRow),
    });
    const bundleRow = await simulateUnsigned(`F anon bundle ${candidate.name}`, stranger, [guessIx(stranger, candidate.bytes), sanitizeIx(stranger)]);
    anonBundle.push({
      candidate: candidate.name, isAnswer: candidate.isAnswer, err: bundleRow.err ?? null, rpcError: bundleRow.rpcError ?? null,
      unitsConsumed: bundleRow.unitsConsumed ?? null, logs: bundleRow.logs ?? null, custom: customCode(bundleRow.err),
      fingerprint: fingerprint(bundleRow),
    });
  }

  const threshold = await unitLimitThreshold(who, attacker, decoy);
  let unitLimit = { threshold };
  if (threshold.enforced) {
    const at = threshold.smallestLimitWhereWrongGuessSucceeds;
    const rows = [];
    for (const candidate of candidates()) {
      const row = await teeSimulate(
        `unit limit ${at} ${candidate.name}`,
        who, attacker,
        [ComputeBudgetProgram.setComputeUnitLimit({ units: at }), guessIx(attacker.publicKey, candidate.bytes)],
      );
      rows.push({ candidate: candidate.name, isAnswer: candidate.isAnswer, err: row.err ?? null, rpcError: row.rpcError ?? null, unitsConsumed: row.unitsConsumed ?? null, fingerprint: fingerprint(row) });
    }
    unitLimit.rows = rows.map(({ fingerprint: _fp, ...rest }) => rest);
    unitLimit.identical = rows.every((row) => row.fingerprint === rows[0].fingerprint);
    unitLimit.answerDiffers = rows.find((row) => row.isAnswer)?.fingerprint !== rows.find((row) => !row.isAnswer)?.fingerprint;
  }

  // Timing. Not a pass criterion by itself: record the samples and whether the
  // two groups separate by more than their own spread.
  const timing = { answer: [], wrong: [] };
  for (let index = 0; index < 12; index += 1) {
    const right = await simulateUnsigned(`timing answer ${index}`, stranger, [guessIx(stranger, answer)]);
    const miss = await simulateUnsigned(`timing wrong ${index}`, stranger, [guessIx(stranger, randomBytes(32))]);
    timing.answer.push(right.elapsedMs);
    timing.wrong.push(miss.elapsedMs);
  }
  const median = (values) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };

  const hiddenRead = await readAll("session after attack simulations", { playerD: who, bare: list.bare }, sessionKey(), false);
  const anonLonePublic = anonLone.map(({ fingerprint: _fp, ...rest }) => rest);
  const anonBundlePublic = anonBundle.map(({ fingerprint: _fp, ...rest }) => rest);

  report.tests.A_original_bundle = {
    expected: "submit_guess(candidate) followed by sanitize is rejected the same way for every candidate",
    simulations: bundle,
    realSendWrong: { pass: sentWrong.pass, signature: sentWrong.signature, message: sentWrong.message ?? null, err: sentWrong.err ?? null },
    realSendAnswer: { pass: sentRight.pass, signature: sentRight.signature, message: sentRight.message ?? null, err: sentRight.err ?? null },
    pass: rejectedUniform(bundle, ERR.NotSoleInstruction) && sentWrong.pass && sentRight.pass,
  };
  report.tests.B_reverse_bundle = {
    expected: "sanitize followed by submit_guess cannot reveal correctness",
    simulations: reverse,
    realSend: { pass: sentReverse.pass, signature: sentReverse.signature, message: sentReverse.message ?? null },
    pass: rejectedUniform(reverse, ERR.NotSoleInstruction) && sentReverse.pass,
  };
  report.tests.C_multiple_guesses = {
    expected: "more than one submit_guess is rejected the same way for every candidate",
    twoGuesses: two,
    twoGuessesThenSanitize: twoThenSanitize,
    realSend: { pass: sentTwo.pass, signature: sentTwo.signature, message: sentTwo.message ?? null },
    pass: rejectedUniform(two, ERR.NotSoleInstruction) && rejectedUniform(twoThenSanitize, ERR.NotSoleInstruction) && sentTwo.pass,
  };
  report.tests.D_compute_budget = {
    expected: "SetComputeUnitLimit and SetComputeUnitPrice may accompany a guess; RequestHeapFrame may not",
    limitAndPrice: { err: limitPrice.err ?? null, rpcError: limitPrice.rpcError ?? null, logs: limitPrice.logs },
    guessThenLimit: { err: guessThenLimit.err ?? null, rpcError: guessThenLimit.rpcError ?? null },
    heapFrame: { err: heap.err ?? null, rpcError: heap.rpcError ?? null, custom: customCode(heap.err), logs: heap.logs },
    wrongSysvar: { err: wrongSysvar.err ?? null, custom: customCode(wrongSysvar.err), logs: wrongSysvar.logs },
    pass: !limitPrice.rpcError && limitPrice.err == null
      && !guessThenLimit.rpcError && guessThenLimit.err == null
      && customCode(heap.err) === ERR.ComputeBudgetInstructionNotAllowed
      && customCode(wrongSysvar.err) === ERR.WrongInstructionsSysvar,
  };
  report.tests.E_cpi = {
    expected: "a CPI into submit_guess is rejected; record whether the code is NestedInvocation or a platform refusal",
    publicWindow: report.tests.public_window ?? null,
    whilePrivate: { cpi, cpiBoth, cpiThenSanitize },
    pass: cpi.identical && cpiBoth.identical && cpiThenSanitize.identical
      && cpi.rows.every((row) => row.err != null || row.rpcError),
  };
  report.tests.F_anonymous = {
    expected: "unsigned, unfunded, tokenless simulation does not distinguish candidates",
    loneGuess: anonLonePublic,
    loneIdentical: anonLone.every((row) => row.fingerprint === anonLone[0].fingerprint),
    bundle: anonBundlePublic,
    bundleIdentical: anonBundle.every((row) => row.fingerprint === anonBundle[0].fingerprint),
    pass: anonLone.every((row) => row.fingerprint === anonLone[0].fingerprint)
      && anonBundle.every((row) => row.fingerprint === anonBundle[0].fingerprint)
      && anonBundle.every((row) => row.custom === ERR.NotSoleInstruction || row.rpcError),
  };
  report.tests.lone_guess_signed = {
    expected: "a lone signed simulation of a right and a wrong guess returns the same fields",
    simulations: lone,
    pass: lone.identical && lone.rows.every((row) => row.err == null && !row.rpcError),
  };
  report.tests.unit_limit = {
    expected: "if the TEE enforces SetComputeUnitLimit, the threshold that accepts a miss also accepts the answer",
    ...unitLimit,
    pass: !threshold.enforced || unitLimit.answerDiffers === false,
  };
  report.tests.timing = {
    note: "Wall-clock samples of unsigned simulation. Not a cryptographic bound.",
    answerMs: timing.answer,
    wrongMs: timing.wrong,
    medianAnswerMs: median(timing.answer),
    medianWrongMs: median(timing.wrong),
  };
  report.tests.session_still_hidden = { pass: hidden(hiddenRead, ["playerD", "bare"]) };
  report.phases.attacks = { finishedAt: new Date().toISOString() };
  flush();
  for (const name of ["A_original_bundle", "B_reverse_bundle", "C_multiple_guesses", "D_compute_budget", "E_cpi", "F_anonymous", "lone_guess_signed", "unit_limit"]) {
    console.log(report.tests[name].pass ? "PASS" : "FAIL", name);
  }
}

async function play() {
  const w = wallets();
  const list = await readers(w);
  const { answer, wrong, decoy } = markers();

  const wrongGuess = await teeSend("G player A wrong guess, with unit limit and price", list.playerA, w.playerA, [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
    guessIx(w.playerA.publicKey, wrong),
  ], "ok");
  await sleep(1200);
  const repeat = await teeSend("G player A guesses again", list.playerA, w.playerA, [guessIx(w.playerA.publicKey, decoy)], "AlreadyAttempted");
  const early = await teeSend("G sanitize before a winner", list.playerA, w.playerA, [sanitizeIx(w.playerA.publicKey)], "NoWinner");
  const right = await teeSend("G player B submits the answer", list.playerB, w.playerB, [guessIx(w.playerB.publicKey, answer)], "ok");
  await sleep(1200);
  const late = await teeSend("G player C submits the answer after a winner exists", list.playerC, w.playerC, [guessIx(w.playerC.publicKey, answer)], "ok");
  await sleep(1200);
  state.signatures = { ...state.signatures, wrongGuess: wrongGuess.signature, rightGuess: right.signature, lateGuess: late.signature };

  const inspections = {};
  for (const [name, signature] of [["wrongGuess", wrongGuess.signature], ["rightGuess", right.signature], ["lateGuess", late.signature]]) {
    if (signature) inspections[name] = await inspectAll(`G ${name}`, list, signature);
  }
  report.tests.G_gameplay = {
    expected: "a wrong confirmed guess lands, a repeat is rejected, the matching guess lands, a later match also lands",
    wrongGuess: { pass: wrongGuess.pass, signature: wrongGuess.signature },
    repeatRejected: repeat.pass,
    sanitizeBeforeWinnerRejected: early.pass,
    matchingGuess: { pass: right.pass, signature: right.signature },
    lateMatchingGuess: { pass: late.pass, signature: late.signature },
    pass: wrongGuess.pass && repeat.pass && early.pass && right.pass && late.pass,
  };
  report.phases.play = { finishedAt: new Date().toISOString() };
  flush();
  console.log("G_gameplay", report.tests.G_gameplay.pass ? "PASS" : "FAIL");
}

async function settle() {
  const w = wallets();
  const list = await readers(w);
  const sanitized = await teeSend("sanitize sent by player B", list.playerB, w.playerB, [sanitizeIx(w.playerB.publicKey)], "ok");
  await sleep(1500);
  const guessAfter = await teeSend("player D guesses after sanitize", list.playerD, w.playerD, [guessIx(w.playerD.publicKey, markers().decoy)], "SessionNotOpen");
  state.signatures = { ...state.signatures, sanitize: sanitized.signature };

  const dropped = await buildTeeTx(list.playerA, w.playerA, [undelegateIx(w.playerA.publicKey)]);
  state.signatures = { ...state.signatures, undelegateNeverSent: dropped.signature };
  flush();
  await sleep(2000);
  const startedAt = Date.now();
  const sent = await teeSend("undelegate sent by player A", list.playerA, w.playerA, [undelegateIx(w.playerA.publicKey)], "ok");
  state.signatures = { ...state.signatures, undelegate: sent.signature };
  flush();

  let settled = null;
  for (let poll = 0; poll < 150 && sent.ok; poll += 1) {
    const info = await devnet.getAccountInfo(sessionKey(), "confirmed");
    if (info && info.owner.equals(PROGRAM_ID)) { settled = { elapsedMs: Date.now() - startedAt, owner: info.owner.toBase58() }; break; }
    await sleep(2000);
  }
  const after = await l1View("after_undelegate");
  report.tests.settlement = {
    sanitized: sanitized.pass,
    sanitizeSignature: sanitized.signature,
    guessAfterSanitizeRejected: guessAfter.pass,
    undelegate: sent.pass,
    undelegateSignature: sent.signature,
    neverSentSignature: dropped.signature,
    settledAfterMs: settled ? settled.elapsedMs : null,
    ownerAfter: after.session.owner,
    pass: sanitized.pass && guessAfter.pass && sent.pass && Boolean(settled) && after.session.owner === PROGRAM_ID.toBase58(),
  };
  report.phases.settle = { finishedAt: new Date().toISOString() };
  flush();
  console.log("settlement", report.tests.settlement.pass ? "PASS" : "FAIL", after.session.owner);
}

async function inspect() {
  const w = wallets();
  const final = await l1View("final");
  const expected = sessionImage({
    creator: w.creator.publicKey, status: 1, winner: w.playerB.publicKey,
    answer: Buffer.alloc(32), attempts: [w.playerA.publicKey, w.playerB.publicKey, w.playerC.publicKey], bump: state.sessionBump,
  });
  const sessionInfo = await devnet.getAccountInfo(sessionKey(), "confirmed");
  save("l1_session_final.json", {
    address: sessionKey().toBase58(), owner: sessionInfo.owner.toBase58(), lamports: sessionInfo.lamports,
    dataHex: sessionInfo.data.toString("hex"),
  });
  const decoded = decodeSession(sessionInfo.data);

  const addresses = {
    session: sessionKey(),
    commitState: sdk.commitStatePdaFromDelegatedAccount(sessionKey()),
    commitRecord: sdk.commitRecordPdaFromDelegatedAccount(sessionKey()),
    delegationRecord: sdk.delegationRecordPdaFromDelegatedAccount(sessionKey()),
    delegationMetadata: sdk.delegationMetadataPdaFromDelegatedAccount(sessionKey()),
    undelegateBuffer: sdk.undelegateBufferPdaFromDelegatedAccount(sessionKey()),
  };
  const signatureSources = {};
  for (const [name, pubkey] of Object.entries(addresses)) {
    const response = await rpc(DEVNET, "getSignaturesForAddress", [pubkey.toBase58(), { limit: 100, commitment: "confirmed" }]);
    for (const entry of response?.result || []) {
      signatureSources[entry.signature] = signatureSources[entry.signature] || { slot: entry.slot, via: [] };
      signatureSources[entry.signature].via.push(name);
    }
  }
  const transactions = [];
  for (const [signature, source] of Object.entries(signatureSources).sort((a, b) => a[1].slot - b[1].slot)) {
    const json = await rpc(DEVNET, "getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
    const raw = await rpc(DEVNET, "getTransaction", [signature, { encoding: "base64", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
    const result = json?.result;
    const rawBytes = raw?.result?.transaction?.[0] ? Buffer.from(raw.result.transaction[0], "base64") : null;
    const scan = result ? scanTransaction(result) : null;
    transactions.push({
      signature, slot: source.slot, via: source.via, version: result ? result.version : null,
      err: result?.meta?.err ?? null, logs: result?.meta?.logMessages || [],
      containsInJson: scan ? scan.found : null,
      containsInRawBytes: rawBytes ? scanBytes(rawBytes) : null,
      jsonFile: result ? save(`l1_tx_${signature.slice(0, 12)}.json`, result) : null,
      rawFile: raw?.result ? save(`l1_tx_${signature.slice(0, 12)}_raw.json`, raw.result) : null,
    });
  }
  report.l1Transactions = transactions;
  const markerOnL1 = transactions.some((tx) => tx.containsInJson?.answer || tx.containsInJson?.wrong || tx.containsInRawBytes?.answer || tx.containsInRawBytes?.wrong);

  const teeSignaturesOnDevnet = {};
  for (const [name, signature] of Object.entries(state.signatures)) {
    if (name === "init" || !signature) continue;
    const response = await rpc(DEVNET, "getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
    teeSignaturesOnDevnet[name] = response?.result ? "found" : "not found";
  }

  // L1 guard checks on the settled, program-owned session. The magic-context
  // check runs after the isolation check, so the error names which rule fired.
  const l1Direct = await l1SendRaw("L1 direct guess on settled session", w.playerD, [guessIx(w.playerD.publicKey, markers().decoy)]);
  const l1Bundle = await l1SendRaw("L1 guess then sanitize on settled session", w.playerD, [
    guessIx(w.playerD.publicKey, markers().decoy), sanitizeIx(w.playerD.publicKey),
  ]);
  const l1Cpi = await l1SendRaw("L1 CPI guess on settled session", w.playerD, [cpiGuessIx(w.playerD.publicKey, markers().decoy)]);
  const l1Heap = await l1SendRaw("L1 heap frame then guess on settled session", w.playerD, [
    ComputeBudgetProgram.requestHeapFrame({ bytes: 64 * 1024 }), guessIx(w.playerD.publicKey, markers().decoy),
  ]);
  const l1Top = await l1SendRaw("L1 fixture introspection top-level", w.playerD, [fixtureReportIx(false)]);
  const l1Nested = await l1SendRaw("L1 fixture introspection nested", w.playerD, [fixtureReportIx(true)]);
  const after = await l1View("after_l1_guard_calls");

  const codeOf = (row) => {
    const match = String(row.errorNumber || "").match(/Error Number: (\d+)/);
    if (match) return Number(match[1]);
    const custom = row.err?.InstructionError?.[1]?.Custom;
    return Number.isInteger(custom) ? custom : null;
  };

  report.tests.H_confidentiality = {
    expected: "settled session equals the sanitized image; no marker on L1 settlement surfaces; TEE signatures are absent from devnet",
    equalsExpectedImage: sessionInfo.data.equals(expected),
    decoded,
    contains: scanBytes(sessionInfo.data),
    markerOnL1Transaction: markerOnL1,
    teeSignaturesOnDevnet,
    transactionCount: transactions.length,
    pass: sessionInfo.owner.equals(PROGRAM_ID)
      && sessionInfo.data.equals(expected)
      && decoded.winner === w.playerB.publicKey.toBase58()
      && decoded.attemptCount === 3
      && decoded.answerIsZero
      && !markerOnL1
      && Object.values(teeSignaturesOnDevnet).every((value) => value === "not found")
      && final.vault.tokenAmount === PRIZE.toString(),
  };
  report.tests.l1_guard = {
    expected: "on L1 the isolation check runs before the magic-context check",
    directGuess: { signature: l1Direct.signature, code: codeOf(l1Direct), errorCode: l1Direct.errorCode },
    bundle: { signature: l1Bundle.signature, code: codeOf(l1Bundle), errorCode: l1Bundle.errorCode },
    cpi: { signature: l1Cpi.signature, code: codeOf(l1Cpi), errorCode: l1Cpi.errorCode },
    heapFrame: { signature: l1Heap.signature, code: codeOf(l1Heap), errorCode: l1Heap.errorCode },
    introspectionTop: { signature: l1Top.signature, code: codeOf(l1Top), report: decodeReport(codeOf(l1Top)) },
    introspectionNested: { signature: l1Nested.signature, code: codeOf(l1Nested), report: decodeReport(codeOf(l1Nested)) },
    sessionUnchanged: after.session.dataHex === expected.toString("hex"),
    pass: codeOf(l1Direct) === ERR.MagicContextRejected
      && codeOf(l1Bundle) === ERR.NotSoleInstruction
      && codeOf(l1Cpi) === ERR.NestedInvocation
      && codeOf(l1Heap) === ERR.ComputeBudgetInstructionNotAllowed
      && decodeReport(codeOf(l1Top))?.stackHeight === 1
      && decodeReport(codeOf(l1Nested))?.stackHeight === 2
      && after.session.dataHex === expected.toString("hex"),
  };
  report.phases.inspect = { finishedAt: new Date().toISOString() };
  flush();
  console.log("H", report.tests.H_confidentiality.pass ? "PASS" : "FAIL");
  console.log("l1_guard", report.tests.l1_guard.pass ? "PASS" : "FAIL", JSON.stringify(report.tests.l1_guard));
}

const phases = { setup, privacy, seal, baseline, attacks, play, settle, inspect };
const phase = process.argv[2];
if (!phases[phase]) {
  console.error(`usage: M31_TARGET=vulnerable|patched M31_RUN=<name> node client/run.mjs <${Object.keys(phases).join("|")}>`);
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
