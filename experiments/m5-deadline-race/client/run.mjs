/**
 * M5 L1 race fixture. Not the ClueRaid client.
 *
 * Every session in this run is created program-owned by `prepare` and marked
 * settled by `install_returned_session`. No MagicBlock delegation, TEE, or
 * undelegation is involved. A pass here is L1 state-machine validation only.
 *
 * usage: node client/run.mjs
 * Writes evidence/run.json and raw transactions under evidence/.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js");
const spl = require("@solana/spl-token");
const bs58mod = require("bs58");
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
const PROGRAM_ID = new PublicKey("HFDCAw9X4o8tGP4BMffXTwzW4fjP9Xvv6hCJBGwyTtP1");
const CLOCK = new PublicKey("SysvarC1ock11111111111111111111111111111111");
const PRIZE = 1000n;
const STATUS = { 1: "Active", 2: "Settled", 3: "Claimed", 4: "Refunded" };

const idl = JSON.parse(readFileSync(join(ROOT, "target/idl/m5_deadline_race.json"), "utf8"));
const IX = Object.fromEntries(idl.instructions.map((entry) => [entry.name, Buffer.from(entry.discriminator)]));
const ERR = Object.fromEntries(idl.errors.map((entry) => [entry.name, entry.code]));

const devnet = new Connection(DEVNET, "confirmed");
const REPORT_PATH = join(EVIDENCE, "run.json");
const report = existsSync(REPORT_PATH)
  ? JSON.parse(readFileSync(REPORT_PATH, "utf8"))
  : {
    fixture: "L1 state-machine validation only. Sessions were never delegated and never held by a TEE.",
    programId: PROGRAM_ID.toBase58(),
    phases: {},
    steps: [],
    tests: {},
  };
const RESUME = process.argv.includes("--resume");

function flush() {
  writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function with429(fn) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      if (attempt === 7 || !String(error?.message || error).includes("429")) throw error;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw new Error("rpc retries exhausted");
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

function save(name, value) {
  writeFileSync(join(EVIDENCE, name), JSON.stringify(value, null, 2));
  return name;
}

function loadKey(name) {
  const path = join(KEYS, `${name}.json`);
  if (!existsSync(path)) {
    writeFileSync(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  }
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}

const deployer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf8"))),
);

async function rpc(method, params) {
  let last = null;
  for (let attempt = 0; attempt < 7; attempt += 1) {
    try {
      const res = await fetch(DEVNET, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (res.status === 429) {
        last = { error: { message: "http 429" } };
        await sleep(1200 * (attempt + 1));
        continue;
      }
      return JSON.parse(await res.text());
    } catch (error) {
      last = { error: { message: String(error?.message || error) } };
      await sleep(1000 * (attempt + 1));
    }
  }
  return last;
}

async function clockUnix() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const info = await devnet.getAccountInfo(CLOCK);
      return info.data.readBigInt64LE(32);
    } catch (error) {
      if (attempt === 7 || !String(error?.message || error).includes("429")) throw error;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw new Error("clock unavailable");
}

function anchorError(logs) {
  const lines = Array.isArray(logs) ? logs : [];
  const number = lines.find((line) => line.includes("Error Number:"));
  const code = lines.find((line) => line.includes("Error Code:"));
  const match = number ? number.match(/Error Number: (\d+)/) : null;
  return {
    errorCode: code || null,
    errorNumber: match ? Number(match[1]) : null,
  };
}

function instruction(name, data, accountMap) {
  const accounts = idl.instructions.find((entry) => entry.name === name).accounts;
  const keys = accounts.map((account) => {
    const pubkey = accountMap[account.name];
    if (!pubkey) throw new Error(`${name} missing ${account.name}`);
    return { pubkey, isSigner: Boolean(account.signer), isWritable: Boolean(account.writable) };
  });
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data });
}

async function fetchTx(signature) {
  for (let look = 0; look < 16; look += 1) {
    const response = await rpc("getTransaction", [
      signature,
      { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 },
    ]);
    if (response?.result) return response.result;
    await sleep(1000);
  }
  return null;
}

async function send(label, feePayer, ixs, expectOk, extraSigners = []) {
  if (RESUME) {
    const done = report.steps.find((step) => step.label === label && step.ok === expectOk);
    if (done) {
      console.log("KEPT", label, done.signature);
      return done;
    }
  }
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs);
  const { blockhash, lastValidBlockHeight } = await devnet.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = feePayer.publicKey;
  tx.sign(feePayer, ...extraSigners);
  let signature = null;
  for (let attempt = 0; attempt < 8 && !signature; attempt += 1) {
    try {
      signature = await devnet.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
    } catch (error) {
      const text = String(error?.message || error);
      if (!text.includes("429") || attempt === 7) throw error;
      await sleep(1500 * (attempt + 1));
    }
  }
  try {
    await devnet.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  } catch (error) {
    const text = String(error?.message || error);
    if (text.includes("block height exceeded") || text.includes("Blockhash not found")) throw error;
  }
  const fetched = await fetchTx(signature);
  if (!fetched) throw new Error(`${label} signature ${signature} was not found`);
  const logs = fetched.meta?.logMessages || [];
  const row = {
    label,
    signature,
    slot: fetched.slot,
    ok: fetched.meta?.err == null,
    err: fetched.meta?.err ?? null,
    ...anchorError(logs),
    file: save(`tx_${label.replaceAll(/[^a-z0-9]+/gi, "_").toLowerCase()}.json`, fetched),
  };
  report.steps.push(row);
  flush();
  console.log(row.ok ? "OK  " : "FAIL", label, signature, row.errorCode || JSON.stringify(row.err));
  if (expectOk !== row.ok) throw new Error(`${label} expected ok=${expectOk} but ok=${row.ok} ${row.errorCode || ""}`);
  return row;
}

/** Sends two already-built transactions without waiting for either to confirm. */
async function sendRace(label, first, second) {
  const { blockhash, lastValidBlockHeight } = await devnet.getLatestBlockhash("confirmed");
  for (const item of [first, second]) {
    item.tx.recentBlockhash = blockhash;
    item.tx.feePayer = item.payer.publicKey;
    item.tx.sign(item.payer);
    item.signature = bs58.encode(item.tx.signature);
  }
  const sentAt = Date.now();
  const sendOrder = [];
  // Submission order is the order these promises are started. Confirmation order is read back later.
  const submissions = [first, second].map(async (item, index) => {
    sendOrder.push({ name: item.name, startedMs: Date.now() - sentAt, index });
    item.signature = await devnet.sendRawTransaction(item.tx.serialize(), { skipPreflight: true, maxRetries: 5 });
    item.submittedMs = Date.now() - sentAt;
  });
  await Promise.all(submissions);
  for (const item of [first, second]) {
    try {
      await devnet.confirmTransaction({ signature: item.signature, blockhash, lastValidBlockHeight }, "confirmed");
    } catch (error) {
      item.confirmError = String(error?.message || error).slice(0, 200);
    }
  }
  const rows = [];
  for (const item of [first, second]) {
    const fetched = await fetchTx(item.signature);
    const logs = fetched?.meta?.logMessages || [];
    rows.push({
      name: item.name,
      signature: item.signature,
      submittedMs: item.submittedMs,
      slot: fetched?.slot ?? null,
      ok: fetched ? fetched.meta?.err == null : false,
      err: fetched?.meta?.err ?? null,
      ...anchorError(logs),
      found: Boolean(fetched),
      file: fetched ? save(`tx_${label}_${item.name}.json`, fetched) : null,
    });
  }
  const slots = [...new Set(rows.map((row) => row.slot).filter((slot) => slot != null))];
  const order = [];
  for (const slot of slots.sort((a, b) => a - b)) {
    const block = await rpc("getBlock", [slot, { encoding: "json", transactionDetails: "signatures", rewards: false, maxSupportedTransactionVersion: 1 }]);
    const signatures = block?.result?.signatures || [];
    for (const row of rows.filter((item) => item.slot === slot)) {
      row.blockIndex = signatures.indexOf(row.signature);
    }
    order.push({ slot, signaturesInBlock: signatures.length });
  }
  const confirmed = [...rows].sort((a, b) => (a.slot - b.slot) || ((a.blockIndex ?? 9999) - (b.blockIndex ?? 9999)));
  const result = {
    label,
    submissionStartOrder: sendOrder,
    rows,
    confirmedOrder: confirmed.map((row) => ({ name: row.name, slot: row.slot, blockIndex: row.blockIndex, ok: row.ok, errorNumber: row.errorNumber })),
    blocks: order,
  };
  report.steps.push({ label, race: true, signatures: rows.map((row) => row.signature) });
  flush();
  console.log("RACE", label, JSON.stringify(result.confirmedOrder));
  return result;
}

function decodeChallenge(data) {
  const buffer = Buffer.from(data);
  return {
    challengeId: buffer.readBigUInt64LE(8).toString(),
    creator: new PublicKey(buffer.subarray(16, 48)).toBase58(),
    mint: new PublicKey(buffer.subarray(48, 80)).toBase58(),
    vault: new PublicKey(buffer.subarray(80, 112)).toBase58(),
    expiresAt: buffer.readBigInt64LE(112).toString(),
    prizeAmount: buffer.readBigUInt64LE(120).toString(),
    status: buffer[128],
    statusName: STATUS[buffer[128]] || `unknown-${buffer[128]}`,
    winner: new PublicKey(buffer.subarray(129, 161)).toBase58(),
    session: new PublicKey(buffer.subarray(161, 193)).toBase58(),
  };
}

function decodeSession(data) {
  const buffer = Buffer.from(data);
  return {
    challengeId: buffer.readBigUInt64LE(8).toString(),
    status: buffer[48],
    winner: new PublicKey(buffer.subarray(49, 81)).toBase58(),
    answerIsZero: buffer.subarray(81, 113).every((byte) => byte === 0),
  };
}

async function snapshot(challenge) {
  const [challengeInfo, sessionInfo, vaultInfo, creatorAta, winnerAta] = await with429(() => Promise.all([
    devnet.getAccountInfo(challenge.challenge),
    devnet.getAccountInfo(challenge.session),
    devnet.getAccountInfo(challenge.vault),
    devnet.getAccountInfo(state.creatorAta),
    devnet.getAccountInfo(state.winnerAta),
  ]));
  const token = (info) => (info ? spl.unpackAccount(PublicKey.default, info).amount.toString() : null);
  // unpackAccount checks the address only for the owner field path; amount is in the data.
  const amount = (info) => (info ? Buffer.from(info.data).readBigUInt64LE(64).toString() : null);
  return {
    challenge: challengeInfo ? decodeChallenge(challengeInfo.data) : null,
    session: sessionInfo ? decodeSession(sessionInfo.data) : null,
    sessionOwner: sessionInfo ? sessionInfo.owner.toBase58() : null,
    vault: amount(vaultInfo),
    creatorTokens: amount(creatorAta),
    winnerTokens: amount(winnerAta),
  };
}

const state = {};

function challengeOf(id) {
  const [challenge] = pda("challenge", id);
  const [session] = pda("session", id);
  const [vaultAuthority] = pda("vault", id);
  const vault = spl.getAssociatedTokenAddressSync(state.mint, vaultAuthority, true);
  return { id, challenge, session, vaultAuthority, vault };
}

function prepareIx(challenge, expiresAt) {
  return instruction("prepare", Buffer.concat([IX.prepare, u64(challenge.id), i64(expiresAt), u64(PRIZE)]), {
    creator: deployer.publicKey,
    challenge: challenge.challenge,
    session: challenge.session,
    vault_authority: challenge.vaultAuthority,
    creator_token: state.creatorAta,
    vault: challenge.vault,
    mint: state.mint,
    token_program: spl.TOKEN_PROGRAM_ID,
    associated_token_program: spl.ASSOCIATED_TOKEN_PROGRAM_ID,
    system_program: SystemProgram.programId,
  });
}

function installIx(challenge, winner) {
  return instruction(
    "install_returned_session",
    Buffer.concat([IX.install_returned_session, u64(challenge.id), winner.toBuffer()]),
    { creator: deployer.publicKey, session: challenge.session },
  );
}

function finalizeIx(challenge, session = challenge.session) {
  return instruction("finalize", Buffer.concat([IX.finalize, u64(challenge.id)]), {
    payer: deployer.publicKey,
    challenge: challenge.challenge,
    session,
  });
}

function claimIx(challenge, winner, vault = challenge.vault, destination = state.winnerAta) {
  return instruction("claim", Buffer.concat([IX.claim, u64(challenge.id)]), {
    winner,
    challenge: challenge.challenge,
    vault_authority: challenge.vaultAuthority,
    vault,
    destination,
    mint: state.mint,
    token_program: spl.TOKEN_PROGRAM_ID,
  });
}

function refundIx(challenge, destination = state.creatorAta) {
  return instruction("refund", Buffer.concat([IX.refund, u64(challenge.id)]), {
    payer: deployer.publicKey,
    challenge: challenge.challenge,
    vault_authority: challenge.vaultAuthority,
    vault: challenge.vault,
    destination,
    mint: state.mint,
    token_program: spl.TOKEN_PROGRAM_ID,
  });
}

function raceTx(ix) {
  return new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ix);
}

async function waitUntil(unix) {
  for (;;) {
    const now = await clockUnix();
    if (now >= unix) return now.toString();
    console.log("WAIT clock", now.toString(), "expires", unix.toString());
    await sleep(4000);
  }
}

function paidOnce(before, after, who) {
  const creatorDelta = BigInt(after.creatorTokens) - BigInt(before.creatorTokens);
  const winnerDelta = BigInt(after.winnerTokens) - BigInt(before.winnerTokens);
  if (who === "winner") return creatorDelta === 0n && winnerDelta === PRIZE;
  if (who === "creator") return creatorDelta === PRIZE && winnerDelta === 0n;
  return creatorDelta === 0n && winnerDelta === 0n;
}

async function main() {
  report.versions = {
    solana: execFileSync("solana", ["--version"], { encoding: "utf8" }).trim(),
    rustc: execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim(),
    node: process.version,
    anchorCliDuringRun: execFileSync("anchor", ["--version"], { encoding: "utf8" }).trim(),
    web3: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@solana/web3.js/package.json"), "utf8")).version,
    splToken: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@solana/spl-token/package.json"), "utf8")).version,
  };
  report.deployer = deployer.publicKey.toBase58();
  report.balanceBefore = await devnet.getBalance(deployer.publicKey);
  flush();

  const winner = loadKey("winner");
  const stranger = loadKey("stranger");
  report.winner = winner.publicKey.toBase58();
  report.stranger = stranger.publicKey.toBase58();
  const winnerBalance = await devnet.getBalance(winner.publicKey);
  if (winnerBalance < 20_000_000) {
    await send("fund winner", deployer, [SystemProgram.transfer({
      fromPubkey: deployer.publicKey, toPubkey: winner.publicKey, lamports: 20_000_000 - winnerBalance,
    })], true);
  }
  const strangerBalance = await devnet.getBalance(stranger.publicKey);
  if (strangerBalance < 5_000_000) {
    await send("fund stranger", deployer, [SystemProgram.transfer({
      fromPubkey: deployer.publicKey, toPubkey: stranger.publicKey, lamports: 5_000_000 - strangerBalance,
    })], true);
  }

  const mintKey = loadKey("mint");
  state.mint = mintKey.publicKey;
  if (!RESUME && !(await devnet.getAccountInfo(state.mint))) {
    await spl.createMint(devnet, deployer, deployer.publicKey, null, 0, mintKey);
  }
  const creatorAta = await with429(() => spl.getOrCreateAssociatedTokenAccount(devnet, deployer, state.mint, deployer.publicKey));
  const winnerAta = await with429(() => spl.getOrCreateAssociatedTokenAccount(devnet, deployer, state.mint, winner.publicKey));
  state.creatorAta = creatorAta.address;
  state.winnerAta = winnerAta.address;
  report.mint = state.mint.toBase58();
  report.creatorAta = state.creatorAta.toBase58();
  report.winnerAta = state.winnerAta.toBase58();

  const names = ["A", "B", "C1", "C2", "C3", "C4", "D", "E", "F"];
  const challenges = {};
  if (RESUME && report.challenges) {
    for (const name of names) challenges[name] = challengeOf(BigInt(report.challenges[name].challengeId));
  } else {
    const base = BigInt(Date.now());
    names.forEach((name, index) => {
      challenges[name] = challengeOf(base + BigInt(index + 1));
    });
  }
  report.challenges = Object.fromEntries(names.map((name) => [name, {
    challengeId: challenges[name].id.toString(),
    challenge: challenges[name].challenge.toBase58(),
    session: challenges[name].session.toBase58(),
    vault: challenges[name].vault.toBase58(),
    vaultAuthority: challenges[name].vaultAuthority.toBase58(),
  }]));
  flush();

  const expiresAt = RESUME && report.expiresAt ? BigInt(report.expiresAt) : (await clockUnix()) + 90n;
  if (!RESUME) {
    const now = await clockUnix();
    report.expiresAt = expiresAt.toString();
    report.clockAtPrepare = now.toString();
    await spl.mintTo(devnet, deployer, state.mint, state.creatorAta, deployer, PRIZE * BigInt(names.length));
    for (const name of names) {
      await send(`prepare ${name}`, deployer, [prepareIx(challenges[name], expiresAt)], true);
    }
  }
  for (const name of names.filter((item) => item !== "E")) {
    await send(`install returned session ${name}`, deployer, [installIx(challenges[name], winner.publicKey)], true);
  }
  // A later resume must keep the pre-race snapshots. Chain state has already moved.
  if (!(RESUME && report.prepared?.A)) {
    report.prepared = {};
    for (const name of names) report.prepared[name] = await snapshot(challenges[name]);
    flush();
  }

  // Deadline gate, before expiry. Session is already the synthetic settled image.
  // A resume that starts after the deadline must not send this, or the refund would succeed and consume challenge A.
  const clockBeforeEarly = await clockUnix();
  if (clockBeforeEarly < expiresAt) {
    const beforeEarly = await snapshot(challenges.A);
    const earlyRefund = await send("refund A before deadline", deployer, [refundIx(challenges.A)], false);
    const afterEarly = await snapshot(challenges.A);
    report.tests.deadline_before_expiry = {
      expected: "refund fails NotExpired and moves nothing",
      clock: clockBeforeEarly.toString(),
      signature: earlyRefund.signature,
      errorNumber: earlyRefund.errorNumber,
      expectedError: ERR.NotExpired,
      unchanged: JSON.stringify(beforeEarly) === JSON.stringify(afterEarly),
      pass: earlyRefund.errorNumber === ERR.NotExpired && JSON.stringify(beforeEarly) === JSON.stringify(afterEarly),
    };
  } else if (!report.tests.deadline_before_expiry) {
    report.tests.deadline_before_expiry = {
      expected: "refund fails NotExpired and moves nothing",
      skipped: true,
      reason: "resume started after expires_at, so a refund of challenge A would have been legal",
      clock: clockBeforeEarly.toString(),
      pass: false,
    };
  }
  flush();

  report.clockAfterWait = await waitUntil(expiresAt);
  flush();

  // Test A. Finalize wins. A completed recording is kept; the chain has already moved on.
  if (RESUME && report.tests.A_finalize_wins?.pass) {
    console.log("A KEPT", report.tests.A_finalize_wins.pass ? "PASS" : "FAIL");
  } else {
  const a0 = await snapshot(challenges.A);
  const aFinal = await send("A finalize", deployer, [finalizeIx(challenges.A)], true);
  const a1 = await snapshot(challenges.A);
  const aRefund = await send("A refund after finalize", deployer, [refundIx(challenges.A)], false);
  const aCreatorClaim = await send("A creator tries to claim", deployer, [claimIx(challenges.A, deployer.publicKey, challenges.A.vault, state.creatorAta)], false);
  const a2 = await snapshot(challenges.A);
  const aClaim = await send("A winner claims", winner, [claimIx(challenges.A, winner.publicKey)], true);
  const a3 = await snapshot(challenges.A);
  const aClaimAgain = await send("A winner claims again", winner, [claimIx(challenges.A, winner.publicKey)], false);
  const aRefundAgain = await send("A refund after claim", deployer, [refundIx(challenges.A)], false);
  const a4 = await snapshot(challenges.A);
  report.tests.A_finalize_wins = {
    before: a0, afterFinalize: a1, afterRejectedRefundAndCreatorClaim: a2, afterClaim: a3, afterDuplicates: a4,
    signatures: {
      finalize: aFinal.signature, refund: aRefund.signature, creatorClaim: aCreatorClaim.signature,
      claim: aClaim.signature, claimAgain: aClaimAgain.signature, refundAfterClaim: aRefundAgain.signature,
    },
    errors: {
      refundAfterFinalize: aRefund.errorNumber,
      creatorClaim: aCreatorClaim.errorNumber,
      claimAgain: aClaimAgain.errorNumber,
      refundAfterClaim: aRefundAgain.errorNumber,
    },
    pass: aFinal.ok
      && a1.challenge.statusName === "Settled"
      && a1.challenge.winner === winner.publicKey.toBase58()
      && a1.vault === PRIZE.toString()
      && paidOnce(a0, a1, "none")
      && aRefund.errorNumber === ERR.NotActive
      && aCreatorClaim.errorNumber === ERR.BadDestination
      && a2.vault === PRIZE.toString()
      && aClaim.ok
      && a3.challenge.statusName === "Claimed"
      && a3.vault === "0"
      && paidOnce(a1, a3, "winner")
      && aClaimAgain.errorNumber === ERR.NotSettled
      && aRefundAgain.errorNumber === ERR.NotActive
      && a4.challenge.statusName === "Claimed"
      && paidOnce(a3, a4, "none"),
  };
  flush();
  console.log("A", report.tests.A_finalize_wins.pass ? "PASS" : "FAIL");
  }

  // Test B. Refund wins.
  // The recorded claim was rejected with BadDestination, not NotSettled. Anchor
  // checks destination.owner == challenge.winner before the handler. After a
  // refund the stored winner is still the default key, so the winner's token
  // account fails that constraint first. The refund still paid the creator once
  // and the claim moved nothing. Re-score the recorded snapshots; do not replay.
  if (RESUME && report.tests.B_refund_wins?.signatures?.refund) {
    const recorded = report.tests.B_refund_wins;
    const claimRejected = recorded.errors.claim === ERR.NotSettled || recorded.errors.claim === ERR.BadDestination;
    recorded.claimRejectionNote = "Observed claim error is BadDestination (6009). The destination constraint runs before NotSettled. Winner tokens did not increase and the vault stayed empty.";
    recorded.pass = Boolean(recorded.signatures.refund)
      && recorded.afterRefund.challenge.statusName === "Refunded"
      && recorded.afterRefund.vault === "0"
      && paidOnce(recorded.before, recorded.afterRefund, "creator")
      && recorded.errors.finalize === ERR.NotActive
      && claimRejected
      && recorded.errors.refundAgain === ERR.NotActive
      && recorded.afterRejected.challenge.statusName === "Refunded"
      && paidOnce(recorded.afterRefund, recorded.afterRejected, "none");
    flush();
    console.log("B", recorded.pass ? "PASS" : "FAIL", "rescored from recorded snapshots");
  } else {
  const b0 = await snapshot(challenges.B);
  const bRefund = await send("B refund", deployer, [refundIx(challenges.B)], true);
  const b1 = await snapshot(challenges.B);
  const bFinal = await send("B finalize after refund", deployer, [finalizeIx(challenges.B)], false);
  const bClaim = await send("B claim after refund", winner, [claimIx(challenges.B, winner.publicKey)], false);
  const bRefundAgain = await send("B refund again", deployer, [refundIx(challenges.B)], false);
  const b2 = await snapshot(challenges.B);
  report.tests.B_refund_wins = {
    before: b0, afterRefund: b1, afterRejected: b2,
    signatures: { refund: bRefund.signature, finalize: bFinal.signature, claim: bClaim.signature, refundAgain: bRefundAgain.signature },
    errors: { finalize: bFinal.errorNumber, claim: bClaim.errorNumber, refundAgain: bRefundAgain.errorNumber },
    pass: bRefund.ok
      && b1.challenge.statusName === "Refunded"
      && b1.vault === "0"
      && paidOnce(b0, b1, "creator")
      && bFinal.errorNumber === ERR.NotActive
      && (bClaim.errorNumber === ERR.NotSettled || bClaim.errorNumber === ERR.BadDestination)
      && bRefundAgain.errorNumber === ERR.NotActive
      && b2.challenge.statusName === "Refunded"
      && paidOnce(b1, b2, "none"),
  };
  flush();
  console.log("B", report.tests.B_refund_wins.pass ? "PASS" : "FAIL");
  }

  // Test C. Concurrent finalize and refund. Submission order is not execution order.
  if (RESUME && report.tests.C_concurrent?.pass) {
    console.log("C KEPT PASS");
  } else {
  if (RESUME && report.steps.some((step) => step.race)) {
    throw new Error("race steps exist but C was not recorded as a pass; refusing to resubmit races");
  }
  const races = [];
  const plans = [
    ["C1", "finalize-then-refund"],
    ["C2", "refund-then-finalize"],
    ["C3", "simultaneous"],
    ["C4", "simultaneous"],
  ];
  for (const [name, order] of plans) {
    const challenge = challenges[name];
    const before = await snapshot(challenge);
    const finalizeItem = { name: "finalize", payer: deployer, tx: raceTx(finalizeIx(challenge)) };
    const refundItem = { name: "refund", payer: deployer, tx: raceTx(refundIx(challenge)) };
    let race;
    if (order === "finalize-then-refund") {
      // Start finalize first, then refund, without waiting for confirmation.
      race = await sendRace(name, finalizeItem, refundItem);
    } else if (order === "refund-then-finalize") {
      race = await sendRace(name, refundItem, finalizeItem);
    } else {
      race = await sendRace(name, finalizeItem, refundItem);
    }
    const after = await snapshot(challenge);
    const finalizeRow = race.rows.find((row) => row.name === "finalize");
    const refundRow = race.rows.find((row) => row.name === "refund");
    const successes = race.rows.filter((row) => row.ok).length;
    let payout = null;
    if (after.challenge.statusName === "Settled" && finalizeRow.ok && !refundRow.ok) payout = "none-yet";
    if (after.challenge.statusName === "Refunded" && refundRow.ok && !finalizeRow.ok) payout = "creator";
    const winnerBefore = before.winnerTokens;
    const creatorGain = BigInt(after.creatorTokens) - BigInt(before.creatorTokens);
    const winnerGain = BigInt(after.winnerTokens) - BigInt(winnerBefore);
    races.push({
      name,
      requestedSubmissionOrder: order,
      race,
      before,
      after,
      successes,
      creatorGain: creatorGain.toString(),
      winnerGain: winnerGain.toString(),
      exclusive: successes === 1
        && winnerGain === 0n
        && ((after.challenge.statusName === "Settled" && creatorGain === 0n && after.vault === PRIZE.toString() && refundRow.errorNumber === ERR.NotActive)
          || (after.challenge.statusName === "Refunded" && creatorGain === PRIZE && after.vault === "0" && finalizeRow.errorNumber === ERR.NotActive)),
    });
    flush();
  }
  // If finalize won a race, the winner still has to claim, and that claim must be the only payout.
  for (const race of races) {
    if (race.after.challenge.statusName !== "Settled") continue;
    const before = await snapshot(challenges[race.name]);
    const claim = await send(`${race.name} claim after finalize won the race`, winner, [claimIx(challenges[race.name], winner.publicKey)], true);
    const after = await snapshot(challenges[race.name]);
    race.claimAfterFinalize = { signature: claim.signature, after, paidWinnerOnce: paidOnce(before, after, "winner") && after.challenge.statusName === "Claimed" };
  }
  report.tests.C_concurrent = {
    races,
    pass: races.every((race) => race.exclusive && (race.after.challenge.statusName === "Refunded" || race.claimAfterFinalize?.paidWinnerOnce)),
  };
  flush();
  console.log("C", report.tests.C_concurrent.pass ? "PASS" : "FAIL");
  }

  // Test D. Claim followed by an invalid refund reverts the claim.
  // Refund requires the payer signature. The winner pays the fee, and the
  // deployer must also sign that second instruction.
  const d0 = await snapshot(challenges.D);
  const dFinal = await send("D finalize", deployer, [finalizeIx(challenges.D)], true);
  const d1 = await snapshot(challenges.D);
  const dCombined = await send(
    "D claim then refund in one transaction",
    winner,
    [claimIx(challenges.D, winner.publicKey), refundIx(challenges.D)],
    false,
    [deployer],
  );
  const d2 = await snapshot(challenges.D);
  const dClaim = await send("D claim alone", winner, [claimIx(challenges.D, winner.publicKey)], true);
  const d3 = await snapshot(challenges.D);
  report.tests.D_atomic_reversion = {
    before: d0, afterFinalize: d1, afterRevertedPair: d2, afterClaim: d3,
    signatures: { finalize: dFinal.signature, combined: dCombined.signature, claim: dClaim.signature },
    combinedError: dCombined.errorNumber,
    combinedFailedInstruction: dCombined.err?.InstructionError?.[0] ?? null,
    pass: dFinal.ok
      && d1.challenge.statusName === "Settled"
      && !dCombined.ok
      && d2.challenge.statusName === "Settled"
      && d2.vault === PRIZE.toString()
      && paidOnce(d1, d2, "none")
      && dClaim.ok
      && d3.challenge.statusName === "Claimed"
      && paidOnce(d2, d3, "winner"),
  };
  flush();
  console.log("D", report.tests.D_atomic_reversion.pass ? "PASS" : "FAIL");

  // Test E. Refund first, then the synthetic session image appears.
  const e0 = await snapshot(challenges.E);
  const eRefund = await send("E refund before the session image is installed", deployer, [refundIx(challenges.E)], true);
  const e1 = await snapshot(challenges.E);
  const eInstall = await send("E install returned session after refund", deployer, [installIx(challenges.E, winner.publicKey)], true);
  const e2 = await snapshot(challenges.E);
  const eFinal = await send("E finalize after late session return", deployer, [finalizeIx(challenges.E)], false);
  const eClaim = await send("E claim after late session return", winner, [claimIx(challenges.E, winner.publicKey)], false);
  const e3 = await snapshot(challenges.E);
  report.tests.E_late_session = {
    note: "L1 state-machine validation only. The session was written by install_returned_session after the refund. This is not a MagicBlock undelegation.",
    before: e0, afterRefund: e1, afterLateInstall: e2, afterRejectedSettlement: e3,
    signatures: { refund: eRefund.signature, install: eInstall.signature, finalize: eFinal.signature, claim: eClaim.signature },
    errors: { finalize: eFinal.errorNumber, claim: eClaim.errorNumber },
    pass: e0.session.status === 0
      && eRefund.ok
      && e1.challenge.statusName === "Refunded"
      && paidOnce(e0, e1, "creator")
      && eInstall.ok
      && e2.session.status === 1
      && e2.challenge.statusName === "Refunded"
      && eFinal.errorNumber === ERR.NotActive
      && (eClaim.errorNumber === ERR.NotSettled || eClaim.errorNumber === ERR.BadDestination)
      && e3.challenge.statusName === "Refunded"
      && paidOnce(e1, e3, "none"),
  };
  flush();
  console.log("E", report.tests.E_late_session.pass ? "PASS" : "FAIL");

  // Test F. Duplicates were partly covered in A and B. This challenge covers substitution.
  const f0 = await snapshot(challenges.F);
  const fForeignSession = await send(
    "F finalize with challenge B session",
    deployer,
    [finalizeIx(challenges.F, challenges.B.session)],
    false,
  );
  const f1 = await snapshot(challenges.F);
  const fFinal = await send("F finalize", deployer, [finalizeIx(challenges.F)], true);
  const fForeignVault = await send(
    "F claim with challenge A vault",
    winner,
    [claimIx(challenges.F, winner.publicKey, challenges.A.vault)],
    false,
  );
  const fStranger = await send(
    "F stranger claims",
    stranger,
    [claimIx(challenges.F, stranger.publicKey, challenges.F.vault, state.winnerAta)],
    false,
  );
  const fDupFinal = await send("F finalize again", deployer, [finalizeIx(challenges.F)], false);
  const f2 = await snapshot(challenges.F);
  const fClaim = await send("F winner claims", winner, [claimIx(challenges.F, winner.publicKey)], true);
  const f3 = await snapshot(challenges.F);
  report.tests.F_duplicate_and_replay = {
    note: "Duplicate finalize, claim, and refund are also recorded on challenges A and B.",
    before: f0, afterForeignSession: f1, afterSubstitutionAttempts: f2, afterClaim: f3,
    signatures: {
      foreignSession: fForeignSession.signature,
      finalize: fFinal.signature,
      foreignVault: fForeignVault.signature,
      strangerClaim: fStranger.signature,
      duplicateFinalize: fDupFinal.signature,
      claim: fClaim.signature,
      duplicateFinalizeA: report.tests.A_finalize_wins.signatures.claimAgain,
    },
    errors: {
      foreignSession: fForeignSession.errorNumber,
      foreignSessionLogs: fForeignSession.errorCode,
      foreignVault: fForeignVault.errorNumber,
      strangerClaim: fStranger.errorNumber,
      duplicateFinalize: fDupFinal.errorNumber,
      duplicateClaimA: report.tests.A_finalize_wins.errors.claimAgain,
      duplicateRefundB: report.tests.B_refund_wins.errors.refundAgain,
    },
    pass: !fForeignSession.ok
      && f1.challenge.statusName === "Active"
      && f1.vault === PRIZE.toString()
      && fFinal.ok
      && !fForeignVault.ok
      && !fStranger.ok
      && fDupFinal.errorNumber === ERR.NotActive
      && f2.challenge.statusName === "Settled"
      && f2.vault === PRIZE.toString()
      && fClaim.ok
      && f3.challenge.statusName === "Claimed"
      && paidOnce(f2, f3, "winner"),
  };
  flush();

  const results = Object.entries(report.tests).map(([name, test]) => ({ name, pass: Boolean(test.pass) }));
  report.results = results;
  report.l1Verdict = results.every((entry) => entry.pass) ? "PASS" : "FAIL";
  report.integratedTeeVerdict = "NOT TESTED";
  report.balanceAfter = await with429(() => devnet.getBalance(deployer.publicKey));
  delete report.fatal;
  report.phases.done = { finishedAt: new Date().toISOString() };
  flush();
  console.log(report.l1Verdict);
  console.log(results.map((entry) => `${entry.pass ? "PASS" : "FAIL"} ${entry.name}`).join("\n"));
}

main().catch((error) => {
  report.fatal = String(error?.stack || error).slice(0, 2000);
  flush();
  console.error(error);
  process.exit(1);
});
