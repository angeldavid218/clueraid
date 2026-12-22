/**
 * Devnet sanitized-commit and L1 settlement probe. Not the ClueRaid client.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js");
const nacl = require("tweetnacl");
const sdk = require("@magicblock-labs/ephemeral-rollups-sdk");
const spl = require("@solana/spl-token");
const bs58 = require("bs58");

const {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  ComputeBudgetProgram,
  sendAndConfirmTransaction,
} = web3;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = join(ROOT, "evidence");
mkdirSync(EVIDENCE, { recursive: true });
mkdirSync(join(ROOT, "keys"), { recursive: true });

const DEVNET = "https://api.devnet.solana.com";
const TEE = "https://devnet-tee.magicblock.app";
const VALIDATOR = new PublicKey("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
const PERMISSION_PROGRAM = new PublicKey("ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1");
const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");
const MAGIC_VAULT = new PublicKey("MagicVau1t999999999999999999999999999999999");
const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const TOKEN_PROGRAM = spl.TOKEN_PROGRAM_ID;
const PRIZE = 1000n;

const idl = JSON.parse(readFileSync(join(ROOT, "target/idl/settlement_probe.json"), "utf8"));
const PROGRAM_ID = new PublicKey(idl.address);
const IX = Object.fromEntries(
  idl.instructions.map((entry) => [entry.name, Buffer.from(entry.discriminator)]),
);

const decode58 = bs58.decode || bs58.default?.decode;

function marker(text) {
  if (Buffer.byteLength(text) !== 32) {
    throw new Error(`${text} is ${Buffer.byteLength(text)} bytes`);
  }
  return Buffer.from(text);
}

const ANSWER_1 = marker("ANSWER1-PHASE06-18DEC2026!!!!!!!");
const WRONG_1 = marker("WRONGGUESS1-A-PHASE06-18DEC26!!!");
const ANSWER_2 = marker("ANSWER2-SAMEIX-PHASE06-18DEC26!!");
const WRONG_2 = marker("WRONGGUESS2-SAMEIX-PHASE06-DEC!!");

const report = {
  startedAt: new Date().toISOString(),
  programId: PROGRAM_ID.toBase58(),
  markers: {
    answer1: ANSWER_1.toString("utf8"),
    wrong1: WRONG_1.toString("utf8"),
    answer2: ANSWER_2.toString("utf8"),
    wrong2: WRONG_2.toString("utf8"),
  },
  steps: [],
};

function loadOrCreate(name) {
  const file = join(ROOT, "keys", name);
  try {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file, "utf8"))));
  } catch {
    const key = Keypair.generate();
    writeFileSync(file, JSON.stringify(Array.from(key.secretKey)));
    return key;
  }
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

function resultPda(id) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("result"), u64(id)],
    PROGRAM_ID,
  )[0];
}

function vaultConfigPda(id) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("vault-config"), u64(id)],
    PROGRAM_ID,
  )[0];
}

function vaultAuthority(id) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), u64(id)],
    PROGRAM_ID,
  )[0];
}

function writable(pubkey, signer = false) {
  return { pubkey, isSigner: signer, isWritable: true };
}

function readonly(pubkey, signer = false) {
  return { pubkey, isSigner: signer, isWritable: false };
}

function instruction(name, keys, data = Buffer.alloc(0)) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys,
    data: Buffer.concat([IX[name], data]),
  });
}

function flush() {
  writeFileSync(join(EVIDENCE, "run.json"), JSON.stringify(report, null, 2));
}

function errText(error) {
  const logs = error?.logs || error?.transactionLogs || [];
  return {
    message: String(error?.message || error).slice(0, 1500),
    logs: Array.isArray(logs) ? logs.slice(0, 50) : [],
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function send(connection, feePayer, instructions, signers = []) {
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }),
    ...instructions,
  );
  const unique = [feePayer];
  for (const signer of signers) {
    if (!unique.some((entry) => entry.publicKey.equals(signer.publicKey))) unique.push(signer);
  }
  let lastError = null;
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    try {
      const signature = await sendAndConfirmTransaction(connection, tx, unique, {
        commitment: "confirmed",
        skipPreflight: false,
      });
      await sleep(400);
      return signature;
    } catch (error) {
      lastError = error;
      const text = String(error?.message || error);
      if (!text.includes("429") && !text.includes("fetch failed")) throw error;
      console.log("RETRY", attempt, text.slice(0, 80));
      await sleep(1000 * attempt);
    }
  }
  throw lastError;
}

async function trySend(label, connection, feePayer, instructions, signers = []) {
  try {
    const signature = await send(connection, feePayer, instructions, signers);
    const row = { label, ok: true, signature };
    report.steps.push(row);
    console.log("OK", label, signature);
    flush();
    return row;
  } catch (error) {
    const row = { label, ok: false, ...errText(error) };
    report.steps.push(row);
    console.log("FAIL", label, row.message.slice(0, 280));
    flush();
    return row;
  }
}

function contains(buffer, marker) {
  return Boolean(buffer && Buffer.from(buffer).includes(marker));
}

async function readAccount(label, connection, pubkey, markers) {
  try {
    const info = await connection.getAccountInfo(pubkey, "confirmed");
    const data = info ? Buffer.from(info.data) : null;
    const row = {
      label,
      ok: true,
      exists: Boolean(info),
      owner: info ? info.owner.toBase58() : null,
      lamports: info ? info.lamports : null,
      dataLength: data ? data.length : 0,
      hits: Object.fromEntries(Object.entries(markers).map(([name, markerValue]) => [name, contains(data, markerValue)])),
      status: data && data.length > 56 ? data[56] : null,
      origin: data && data.length > 185 ? data[185] : null,
      winner: data && data.length >= 89 ? new PublicKey(data.subarray(57, 89)).toBase58() : null,
    };
    report.steps.push(row);
    console.log("READ", label, row.exists ? row.owner : "missing", row.hits, "status", row.status, "origin", row.origin);
    flush();
    return row;
  } catch (error) {
    const row = { label, ok: false, ...errText(error) };
    report.steps.push(row);
    console.log("READ FAIL", label, row.message.slice(0, 240));
    flush();
    return row;
  }
}

function scanValue(value, markers, hits, pathName) {
  if (value == null) return;
  if (typeof value === "string") {
    for (const [name, markerValue] of Object.entries(markers)) {
      if (value.includes(markerValue.toString("utf8"))) hits.push(`${pathName}:${name}:utf8`);
      try {
        if (Buffer.from(value, "base64").includes(markerValue)) hits.push(`${pathName}:${name}:base64`);
      } catch {
        /* not base64 */
      }
      try {
        if (decode58 && Buffer.from(decode58(value)).includes(markerValue)) hits.push(`${pathName}:${name}:base58`);
      } catch {
        /* not base58 */
      }
    }
    return;
  }
  if (typeof value === "object") {
    const entries = Array.isArray(value) ? value.entries() : Object.entries(value);
    for (const [key, entry] of entries) scanValue(entry, markers, hits, `${pathName}.${key}`);
  }
}

async function inspectTx(label, connection, signature, markers) {
  if (!signature) return { label, ok: false, message: "no signature" };
  try {
    let tx = null;
    let versionError = null;
    try {
      tx = await connection.getTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
    } catch (error) {
      versionError = String(error.message || error).slice(0, 300);
    }
    if (!tx) {
      tx = await connection.getTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 1,
      });
    }
    const hits = [];
    scanValue(tx, markers, hits, "tx");
    const row = {
      label,
      ok: true,
      found: Boolean(tx),
      versionError,
      err: tx?.meta?.err ?? null,
      logs: (tx?.meta?.logMessages || []).slice(0, 40),
      markerHits: hits,
    };
    report.steps.push(row);
    console.log("TX", label, row.found ? `hits=${hits.length}` : "not-found", hits.slice(0, 6).join(","));
    if (tx) {
      const file = `${label.replace(/[^a-z0-9-_]+/gi, "_")}.json`;
      writeFileSync(join(EVIDENCE, file), JSON.stringify(tx, null, 2));
      row.evidenceFile = file;
    }
    flush();
    return row;
  } catch (error) {
    const row = { label, ok: false, ...errText(error) };
    report.steps.push(row);
    console.log("TX FAIL", label, row.message.slice(0, 240));
    flush();
    return row;
  }
}

async function authed(owner) {
  const { token, expiresAt } = await sdk.getAuthToken(
    TEE,
    owner.publicKey,
    async (message) => nacl.sign.detached(message, owner.secretKey),
  );
  return {
    token,
    expiresAt,
    connection: new Connection(`${TEE}?token=${encodeURIComponent(token)}`, "confirmed"),
  };
}

function encodeMembers(members) {
  const body = Buffer.alloc(4 + members.length * 33);
  body.writeUInt32LE(members.length, 0);
  let offset = 4;
  for (const member of members) {
    body.writeUInt8(member.flags, offset);
    offset += 1;
    member.pubkey.toBuffer().copy(body, offset);
    offset += 32;
  }
  return body;
}

function permissionIx(name, creator, result, isPrivate, members = []) {
  const permission = sdk.permissionPdaFromAccount(result);
  const data = Buffer.concat([Buffer.from([isPrivate ? 1 : 0]), name === "set_access" ? encodeMembers(members) : Buffer.alloc(0)]);
  return instruction(name, [
    writable(creator.publicKey, true),
    writable(result),
    writable(permission),
    readonly(PERMISSION_PROGRAM),
    writable(MAGIC_VAULT),
    readonly(MAGIC_PROGRAM),
  ], data);
}

function delegateIx(creator, result, id) {
  return instruction("delegate", [
    writable(creator.publicKey, true),
    writable(sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(result, PROGRAM_ID)),
    writable(sdk.delegationRecordPdaFromDelegatedAccount(result)),
    writable(sdk.delegationMetadataPdaFromDelegatedAccount(result)),
    writable(result),
    readonly(VALIDATOR),
    readonly(PROGRAM_ID),
    readonly(DELEGATION_PROGRAM),
    readonly(SystemProgram.programId),
  ], u64(id));
}

function commitIx(name, payer, result) {
  return instruction(name, [
    writable(payer.publicKey, true),
    writable(result),
    readonly(MAGIC_PROGRAM),
    writable(MAGIC_CONTEXT),
  ]);
}

let vaults = {};
let mintKey = null;
let creatorKey = null;

function settleIx(name, signer, id, destination) {
  const result = resultPda(id);
  const config = vaultConfigPda(id);
  return instruction(name, [
    readonly(signer.publicKey, true),
    writable(result),
    writable(config),
    writable(vaults[id]),
    readonly(vaultAuthority(id)),
    writable(destination),
    readonly(mintKey),
    readonly(creatorKey),
    readonly(TOKEN_PROGRAM),
  ], u64(id));
}

async function tokenAmount(connection, pubkey) {
  const balance = await connection.getTokenAccountBalance(pubkey, "confirmed");
  return balance.value.amount;
}

async function waitForOwner(connection, pubkey, owner, attempts = 20) {
  for (let i = 0; i < attempts; i += 1) {
    const info = await connection.getAccountInfo(pubkey, "confirmed");
    if (info && info.owner.equals(owner)) return info;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return connection.getAccountInfo(pubkey, "confirmed");
}

async function main() {
  const prior = (() => {
    try {
      return JSON.parse(readFileSync(join(EVIDENCE, "run.json"), "utf8"));
    } catch {
      return {};
    }
  })();
  const devnet = new Connection(DEVNET, "confirmed");
  const payerPath = join(process.env.HOME, ".config/solana/id.json");
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(payerPath, "utf8"))));
  const playerA = loadOrCreate("player-a.json");
  const playerB = loadOrCreate("player-b.json");
  const observer = loadOrCreate("observer.json");
  const attacker = loadOrCreate("attacker.json");
  report.wallets = {
    payer: payer.publicKey.toBase58(),
    playerA: playerA.publicKey.toBase58(),
    playerB: playerB.publicKey.toBase58(),
    observer: observer.publicKey.toBase58(),
    attacker: attacker.publicKey.toBase58(),
  };
  report.creator = payer.publicKey.toBase58();

  const version = await fetch(TEE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getVersion" }),
  }).then((response) => response.json());
  report.teeVersion = version.result;
  console.log("TEE", JSON.stringify(version.result));
  try {
    await sdk.verifyTeeRpcIntegrity(TEE);
    report.attestation = { ok: true, measurementPinned: false };
    console.log("ATTEST OK");
  } catch (error) {
    report.attestation = { ok: false, ...errText(error) };
    console.log("ATTEST FAIL", report.attestation.message);
  }
  flush();

  const balance = await devnet.getBalance(payer.publicKey);
  report.payerLamportsBefore = balance;
  console.log("PAYER", balance);
  if (balance < 200_000_000) throw new Error(`Payer has ${balance} lamports`);

  const programInfo = await devnet.getAccountInfo(PROGRAM_ID);
  if (!programInfo) {
    const out = execFileSync("solana", [
      "program", "deploy",
      join(ROOT, "target/deploy/settlement_probe.so"),
      "--program-id", join(ROOT, "target/deploy/settlement_probe-keypair.json"),
      "--keypair", payerPath,
      "--url", "devnet",
      "--commitment", "confirmed",
    ], { encoding: "utf8" });
    const signature = out.split("\n").find((line) => line.startsWith("Signature:")) || "deployed";
    report.steps.push({ label: "deploy", ok: true, signature });
    console.log(signature);
  } else {
    report.steps.push({ label: "deploy", ok: true, skipped: true });
  }
  flush();

  creatorKey = payer.publicKey;
  const existingResult = await devnet.getAccountInfo(resultPda(4));
  let mint;
  let creatorAta;
  let winnerAta;
  let attackerAta;
  if (prior.mint && existingResult) {
    mint = new PublicKey(prior.mint);
    creatorAta = { address: new PublicKey(prior.creatorAta) };
    winnerAta = { address: new PublicKey(prior.winnerAta) };
    attackerAta = { address: new PublicKey(prior.attackerAta) };
    vaults = Object.fromEntries(Object.entries(prior.vaults).map(([id, address]) => [id, new PublicKey(address)]));
    console.log("REUSE mint", prior.mint);
  } else {
    mint = await spl.createMint(devnet, payer, payer.publicKey, null, 0);
    creatorAta = await spl.getOrCreateAssociatedTokenAccount(devnet, payer, mint, payer.publicKey);
    winnerAta = await spl.getOrCreateAssociatedTokenAccount(devnet, payer, mint, playerB.publicKey);
    attackerAta = await spl.getOrCreateAssociatedTokenAccount(devnet, payer, mint, attacker.publicKey);
    vaults = {};
    for (const id of [1, 2, 3, 4]) {
      const authority = vaultAuthority(id);
      const vault = await spl.getOrCreateAssociatedTokenAccount(devnet, payer, mint, authority, true);
      await spl.mintTo(devnet, payer, mint, vault.address, payer, PRIZE);
      vaults[id] = vault.address;
    }
  }
  mintKey = mint;
  report.mint = mint.toBase58();
  report.creatorAta = creatorAta.address.toBase58();
  report.winnerAta = winnerAta.address.toBase58();
  report.attackerAta = attackerAta.address.toBase58();
  report.vaults = Object.fromEntries(Object.entries(vaults).map(([id, address]) => [id, address.toBase58()]));
  flush();

  async function initialize(id, expiresAt) {
    const result = resultPda(id);
    const existing = await devnet.getAccountInfo(result);
    if (existing && existing.owner.equals(PROGRAM_ID)) {
      const row = { label: `initialize ${id}`, ok: true, skipped: true };
      report.steps.push(row);
      console.log("SKIP init", id);
      return row;
    }
    return trySend(`initialize ${id}`, devnet, payer, [
      instruction("initialize", [
        writable(result),
        writable(vaultConfigPda(id)),
        readonly(vaults[id]),
        readonly(vaultAuthority(id)),
        writable(payer.publicKey, true),
        readonly(TOKEN_PROGRAM),
        readonly(SystemProgram.programId),
      ], Buffer.concat([u64(id), i64(expiresAt), u64(PRIZE)])),
    ]);
  }

  await initialize(4, 1);
  const refund4 = await trySend("chal4 refund open expired", devnet, payer, [
    settleIx("refund", payer, 4, creatorAta.address),
  ]);
  const claimAfterRefund = await trySend("chal4 claim after refund", devnet, payer, [
    settleIx("claim", playerB, 4, winnerAta.address),
  ], [playerB]);
  const refundAgain = await trySend("chal4 refund twice", devnet, payer, [
    settleIx("refund", payer, 4, creatorAta.address),
  ]);
  report.challenge4 = {
    refund: refund4,
    claimAfterRefund,
    refundAgain,
    creatorBalance: await tokenAmount(devnet, creatorAta.address),
    vaultBalance: await tokenAmount(devnet, vaults[4]),
  };
  console.log("CHAL4", report.challenge4.creatorBalance, report.challenge4.vaultBalance);

  await initialize(3, 1);
  const chal3Bytes = (await devnet.getAccountInfo(resultPda(3)))?.data;
  const chal3AnswerSet = chal3Bytes && Buffer.from(chal3Bytes.subarray(89, 121)).some((byte) => byte !== 0);
  const chal3GuessesSet = chal3Bytes && Buffer.from(chal3Bytes.subarray(121, 185)).some((byte) => byte !== 0);
  const chal3Status = chal3Bytes ? chal3Bytes[56] : 0;
  if (!chal3AnswerSet) {
    await trySend("chal3 seal on L1", devnet, payer, [
      instruction("seal_answer", [readonly(payer.publicKey, true), writable(resultPda(3))], ANSWER_1),
    ]);
  }
  if (!chal3GuessesSet) {
    await trySend("chal3 wrong on L1", devnet, payer, [
      instruction("submit_guess", [readonly(playerA.publicKey, true), writable(resultPda(3))], WRONG_1),
    ], [playerA]);
    await trySend("chal3 right on L1", devnet, payer, [
      instruction("submit_guess", [readonly(attacker.publicKey, true), writable(resultPda(3))], ANSWER_1),
    ], [attacker]);
  }
  if (chal3Status === 0) {
    await trySend("chal3 sanitize on L1", devnet, payer, [
      instruction("sanitize", [readonly(payer.publicKey, true), writable(resultPda(3))]),
    ]);
  }
  const forgedClaim = await trySend("chal3 forged settled claim", devnet, payer, [
    settleIx("claim", attacker, 3, attackerAta.address),
  ], [attacker]);
  const forgedRefund = await trySend("chal3 refund invalid settlement", devnet, payer, [
    settleIx("refund", payer, 3, creatorAta.address),
  ]);
  report.challenge3 = {
    forgedClaim,
    forgedRefund,
    account: await readAccount("chal3 after forge", devnet, resultPda(3), { answer1: ANSWER_1, wrong1: WRONG_1 }),
    attackerBalance: await tokenAmount(devnet, attackerAta.address),
    vaultBalance: await tokenAmount(devnet, vaults[3]),
  };

  const payerTee = await authed(payer);
  const aTee = await authed(playerA);
  const bTee = await authed(playerB);
  const observerTee = await authed(observer);
  const bareTee = new Connection(TEE, "confirmed");

  async function openPrivate(id, answer, wrong) {
    const result = resultPda(id);
    await initialize(id, 1);
    await trySend(`delegate ${id}`, devnet, payer, [delegateIx(payer, result, id)]);
    await readAccount(`l1 delegated ${id}`, devnet, result, { answer, wrong });
    await trySend(`permission ${id}`, payerTee.connection, payer, [
      permissionIx("init_permission", payer, result, true),
    ]);
    await trySend(`seal ${id}`, payerTee.connection, payer, [
      instruction("seal_answer", [readonly(payer.publicKey, true), writable(result)], answer),
    ]);
    const wrongSend = await trySend(`wrong guess ${id}`, aTee.connection, payer, [
      instruction("submit_guess", [readonly(playerA.publicKey, true), writable(result)], wrong),
    ], [playerA]);
    const rightSend = await trySend(`right guess ${id}`, bTee.connection, payer, [
      instruction("submit_guess", [readonly(playerB.publicKey, true), writable(result)], answer),
    ], [playerB]);
    await readAccount(`bare during private ${id}`, bareTee, result, { answer, wrong });
    await readAccount(`observer during private ${id}`, observerTee.connection, result, { answer, wrong });
    await readAccount(`player B during private ${id}`, bTee.connection, result, { answer, wrong });
    await readAccount(`l1 during private ${id}`, devnet, result, { answer, wrong });
    await inspectTx(`devnet wrong guess ${id}`, devnet, wrongSend.signature, { answer, wrong });
    await inspectTx(`devnet right guess ${id}`, devnet, rightSend.signature, { answer, wrong });
    return { result, wrongSend, rightSend };
  }

  const chal1 = await openPrivate(1, ANSWER_1, WRONG_1);
  const earlyClaim = await trySend("claim while delegated", devnet, payer, [
    settleIx("claim", playerB, 1, winnerAta.address),
  ], [playerB]);
  const earlyRefund = await trySend("refund while delegated", devnet, payer, [
    settleIx("refund", payer, 1, creatorAta.address),
  ]);
  const fakeUndelegate = await trySend("direct process_undelegation", devnet, payer, [
    instruction("process_undelegation", [
      writable(chal1.result),
      readonly(sdk.undelegateBufferPdaFromDelegatedAccount(chal1.result)),
      writable(payer.publicKey, true),
      readonly(SystemProgram.programId),
    ], Buffer.concat([Buffer.from([0, 0, 0, 0])])),
  ]);
  const sanitize = await trySend("sanitize separate tx", payerTee.connection, payer, [
    instruction("sanitize", [readonly(payer.publicKey, true), writable(chal1.result)]),
  ]);
  await trySend("grant payer read after sanitize", payerTee.connection, payer, [
    permissionIx("set_access", payer, chal1.result, true, [{ pubkey: payer.publicKey, flags: 0 }]),
  ]);
  const sanitizedRead = await readAccount("payer tee after sanitize", payerTee.connection, chal1.result, {
    answer1: ANSWER_1,
    wrong1: WRONG_1,
  });
  const undelegate = await trySend("undelegate sanitized", payerTee.connection, payer, [
    commitIx("undelegate", payer, chal1.result),
  ]);
  const finalized = await waitForOwner(devnet, chal1.result, PROGRAM_ID);
  const l1Final = await readAccount("l1 after sanitized undelegate", devnet, chal1.result, {
    answer1: ANSWER_1,
    wrong1: WRONG_1,
  });
  const signatures = await devnet.getSignaturesForAddress(chal1.result, { limit: 10 });
  report.challenge1Signatures = signatures.map((entry) => entry.signature);
  const settlementSig = signatures.map((entry) => entry.signature).find((sig) => sig !== undelegate.signature);
  const settlementScan = await inspectTx("l1 settlement chal1", devnet, settlementSig, {
    answer1: ANSWER_1,
    wrong1: WRONG_1,
  });
  await inspectTx("tee undelegate chal1", payerTee.connection, undelegate.signature, {
    answer1: ANSWER_1,
    wrong1: WRONG_1,
  });
  const da = {};
  for (const [name, pda] of [
    ["commitState", sdk.commitStatePdaFromDelegatedAccount(chal1.result)],
    ["commitRecord", sdk.commitRecordPdaFromDelegatedAccount(chal1.result)],
    ["delegationRecord", sdk.delegationRecordPdaFromDelegatedAccount(chal1.result)],
    ["delegationMetadata", sdk.delegationMetadataPdaFromDelegatedAccount(chal1.result)],
    ["undelegateBuffer", sdk.undelegateBufferPdaFromDelegatedAccount(chal1.result)],
  ]) {
    const info = await devnet.getAccountInfo(pda, "confirmed");
    da[name] = info ? { owner: info.owner.toBase58(), len: info.data.length, hits: contains(info.data, ANSWER_1) || contains(info.data, WRONG_1) } : null;
  }
  report.challenge1 = {
    result: chal1.result.toBase58(),
    earlyClaim,
    earlyRefund,
    fakeUndelegate,
    sanitize,
    sanitizedRead,
    undelegate,
    finalizedOwner: finalized ? finalized.owner.toBase58() : null,
    l1Final,
    settlementSig,
    settlementScan,
    da,
  };

  const chal2 = await openPrivate(2, ANSWER_2, WRONG_2);
  const sameIx = await trySend("sanitize and undelegate same instruction", payerTee.connection, payer, [
    commitIx("sanitize_and_undelegate", payer, chal2.result),
  ]);
  await waitForOwner(devnet, chal2.result, PROGRAM_ID);
  const l1Same = await readAccount("l1 after same-instruction commit", devnet, chal2.result, {
    answer2: ANSWER_2,
    wrong2: WRONG_2,
  });
  const sigs2 = await devnet.getSignaturesForAddress(chal2.result, { limit: 8 });
  const settlement2 = sigs2.map((entry) => entry.signature).find((sig) => sig !== sameIx.signature);
  const scan2 = await inspectTx("l1 settlement chal2", devnet, settlement2, {
    answer2: ANSWER_2,
    wrong2: WRONG_2,
  });
  report.challenge2 = {
    result: chal2.result.toBase58(),
    sameIx,
    l1Same,
    settlementSig: settlement2,
    scan2,
    signatures: sigs2.map((entry) => entry.signature),
  };

  const bothRefundFirst = await trySend("same tx refund then claim", devnet, payer, [
    settleIx("refund", payer, 1, creatorAta.address),
    settleIx("claim", playerB, 1, winnerAta.address),
  ], [playerB]);
  const bothClaimFirst = await trySend("same tx claim then refund", devnet, payer, [
    settleIx("claim", playerB, 1, winnerAta.address),
    settleIx("refund", payer, 1, creatorAta.address),
  ], [playerB]);
  const forgedWinner = await trySend("forged winner claim", devnet, payer, [
    settleIx("claim", attacker, 1, attackerAta.address),
  ], [attacker]);
  const substituted = await trySend("substitute chal2 result into chal1 claim", devnet, payer, [
    instruction("claim", [
      readonly(playerB.publicKey, true),
      writable(resultPda(2)),
      writable(vaultConfigPda(1)),
      writable(vaults[1]),
      readonly(vaultAuthority(1)),
      writable(winnerAta.address),
      readonly(mint),
      readonly(payer.publicKey),
      readonly(TOKEN_PROGRAM),
    ], u64(1)),
  ], [playerB]);
  const unauthorized = await trySend("unauthorized account as result", devnet, payer, [
    instruction("claim", [
      readonly(playerB.publicKey, true),
      writable(mint),
      writable(vaultConfigPda(1)),
      writable(vaults[1]),
      readonly(vaultAuthority(1)),
      writable(winnerAta.address),
      readonly(mint),
      readonly(payer.publicKey),
      readonly(TOKEN_PROGRAM),
    ], u64(1)),
  ], [playerB]);
  const reuseVault = await trySend("reuse chal1 winner against chal4 vault", devnet, payer, [
    instruction("claim", [
      readonly(playerB.publicKey, true),
      writable(resultPda(1)),
      writable(vaultConfigPda(4)),
      writable(vaults[4]),
      readonly(vaultAuthority(4)),
      writable(winnerAta.address),
      readonly(mint),
      readonly(payer.publicKey),
      readonly(TOKEN_PROGRAM),
    ], u64(4)),
  ], [playerB]);
  const refundSettled = await trySend("refund valid settled result", devnet, payer, [
    settleIx("refund", payer, 1, creatorAta.address),
  ]);
  const claim = await trySend("valid claim", devnet, payer, [
    settleIx("claim", playerB, 1, winnerAta.address),
  ], [playerB]);
  const claimTwice = await trySend("claim twice", devnet, payer, [
    settleIx("claim", playerB, 1, winnerAta.address),
  ], [playerB]);
  const refundAfter = await trySend("refund after claim", devnet, payer, [
    settleIx("refund", payer, 1, creatorAta.address),
  ]);
  report.adversarial = {
    bothRefundFirst,
    bothClaimFirst,
    forgedWinner,
    substituted,
    unauthorized,
    reuseVault,
    refundSettled,
    claim,
    claimTwice,
    refundAfter,
  };
  report.balances = {
    vault1: await tokenAmount(devnet, vaults[1]),
    vault2: await tokenAmount(devnet, vaults[2]),
    winner: await tokenAmount(devnet, winnerAta.address),
    attacker: await tokenAmount(devnet, attackerAta.address),
    creator: await tokenAmount(devnet, creatorAta.address),
  };
  const vaultInfo = await devnet.getAccountInfo(vaults[1]);
  const mintInfo = await devnet.getAccountInfo(mint);
  report.vaultOwnerAfter = vaultInfo.owner.toBase58();
  report.mintOwnerAfter = mintInfo.owner.toBase58();
  report.payerLamportsAfter = await devnet.getBalance(payer.publicKey);
  flush();
  console.log("BALANCES", report.balances);
  console.log("DONE");
}

main().catch((error) => {
  report.fatal = errText(error);
  flush();
  console.error(report.fatal.message);
  process.exit(1);
});
