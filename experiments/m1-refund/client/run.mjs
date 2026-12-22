/**
 * Devnet run for M1. Not the ClueRaid client.
 * Refunds a vault while the session stays owned by the delegation program.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js");
const spl = require("@solana/spl-token");
const sdk = require("@magicblock-labs/ephemeral-rollups-sdk");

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
const EVIDENCE = join(ROOT, "evidence");
mkdirSync(EVIDENCE, { recursive: true });

const DEVNET = "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("Fn8tmrH5Um6ENddFzu2TRMCQdGadvARB5CHC8Djwwuqz");
const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const VALIDATOR = new PublicKey("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
const CLOCK = new PublicKey("SysvarC1ock11111111111111111111111111111111");
const TOKEN_PROGRAM = spl.TOKEN_PROGRAM_ID;
const ATA_PROGRAM = spl.ASSOCIATED_TOKEN_PROGRAM_ID;
const PRIZE = 1000n;
const DEADLINE_OFFSET_SEC = 120;

const idl = JSON.parse(readFileSync(join(ROOT, "target/idl/m1_refund.json"), "utf8"));
const IX = Object.fromEntries(
  idl.instructions.map((entry) => [entry.name, Buffer.from(entry.discriminator)]),
);

const payer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync("/Users/angel/.config/solana/id.json", "utf8"))),
);
const connection = new Connection(DEVNET, "confirmed");

const report = {
  startedAt: new Date().toISOString(),
  programId: PROGRAM_ID.toBase58(),
  payer: payer.publicKey.toBase58(),
  steps: [],
  tests: {},
};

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
  return PublicKey.findProgramAddressSync(
    [Buffer.from(seed), u64(id)],
    PROGRAM_ID,
  )[0];
}

function writable(pubkey, signer = false) {
  return { pubkey, isSigner: signer, isWritable: true };
}

function readonly(pubkey, signer = false) {
  return { pubkey, isSigner: signer, isWritable: false };
}

function flush() {
  writeFileSync(join(EVIDENCE, "run.json"), JSON.stringify(report, null, 2));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function anchorError(logs) {
  const lines = Array.isArray(logs) ? logs : [];
  const code = lines.find((line) => line.includes("Error Code:")) || null;
  const number = lines.find((line) => line.includes("Error Number:")) || null;
  const custom = lines.find((line) => line.includes("custom program error")) || null;
  return { errorCode: code, errorNumber: number, custom };
}

async function clockUnix() {
  const info = await connection.getAccountInfo(CLOCK);
  if (!info) throw new Error("clock sysvar missing");
  return info.data.readBigInt64LE(32);
}

async function submit(label, instruction, expectOk) {
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const tx = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
      instruction,
    );
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = payer.publicKey;
    tx.sign(payer);
    try {
      const signature = await connection.sendRawTransaction(tx.serialize(), {
        skipPreflight: true,
        maxRetries: 5,
      });
      await connection.confirmTransaction(
        { signature, blockhash, lastValidBlockHeight },
        "confirmed",
      );
      const fetched = await connection.getTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 1,
      });
      const file = `tx_${label.replaceAll(/[^a-z0-9]+/gi, "_").toLowerCase()}.json`;
      writeFileSync(join(EVIDENCE, file), JSON.stringify(fetched, null, 2));
      const logs = fetched?.meta?.logMessages || [];
      const err = fetched?.meta?.err ?? null;
      const row = {
        label,
        signature,
        ok: err == null,
        err,
        ...anchorError(logs),
        file,
        logs: logs.slice(0, 40),
      };
      report.steps.push(row);
      flush();
      console.log(row.ok ? "OK" : "FAIL", label, signature, row.errorCode || row.err);
      if (expectOk !== row.ok) {
        throw new Error(`${label} expected ok=${expectOk} but ok=${row.ok}`);
      }
      return row;
    } catch (error) {
      lastError = error;
      const text = String(error?.message || error);
      if (text.includes("expected ok=")) throw error;
      console.log("RETRY", label, attempt, text.slice(0, 160));
      await sleep(1500 * attempt);
    }
  }
  throw lastError;
}

function decodeChallenge(data) {
  const buffer = Buffer.from(data);
  let offset = 8;
  const challengeId = buffer.readBigUInt64LE(offset);
  offset += 8;
  const creator = new PublicKey(buffer.subarray(offset, offset + 32));
  offset += 32;
  const mint = new PublicKey(buffer.subarray(offset, offset + 32));
  offset += 32;
  const vault = new PublicKey(buffer.subarray(offset, offset + 32));
  offset += 32;
  const expiresAt = buffer.readBigInt64LE(offset);
  offset += 8;
  const prize = buffer.readBigUInt64LE(offset);
  offset += 8;
  const clueLen = buffer.readUInt32LE(offset);
  offset += 4;
  const clue = buffer.subarray(offset, offset + clueLen).toString("utf8");
  offset += clueLen;
  const status = buffer[offset];
  offset += 1;
  const winner = new PublicKey(buffer.subarray(offset, offset + 32));
  offset += 32;
  const session = new PublicKey(buffer.subarray(offset, offset + 32));
  offset += 32;
  const rentPayer = new PublicKey(buffer.subarray(offset, offset + 32));
  offset += 32;
  const rollback = buffer[offset];
  offset += 1;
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

async function snapshot(label, accounts) {
  const rows = {};
  for (const [name, pubkey] of Object.entries(accounts)) {
    const info = await connection.getAccountInfo(pubkey);
    const row = {
      address: pubkey.toBase58(),
      exists: Boolean(info),
      owner: info ? info.owner.toBase58() : null,
      lamports: info ? info.lamports : 0,
      dataLength: info ? info.data.length : 0,
    };
    if (info && info.owner.equals(TOKEN_PROGRAM)) {
      const parsed = spl.unpackAccount(pubkey, info);
      row.tokenAmount = parsed.amount.toString();
      row.tokenAuthority = parsed.owner.toBase58();
      row.tokenDelegate = parsed.delegate ? parsed.delegate.toBase58() : null;
      row.mint = parsed.mint.toBase58();
    }
    if (info && info.owner.equals(PROGRAM_ID) && name === "challenge") {
      row.challenge = decodeChallenge(info.data);
    }
    rows[name] = row;
  }
  report.snapshots = report.snapshots || {};
  report.snapshots[label] = rows;
  flush();
  return rows;
}

function initIx(id, expiresAt, mint, creatorAta, vaultAta) {
  const challenge = pda("challenge", id);
  const session = pda("session", id);
  const vaultAuthority = pda("vault", id);
  const buffer = PublicKey.findProgramAddressSync(
    [Buffer.from("buffer"), session.toBuffer()],
    PROGRAM_ID,
  )[0];
  const record = PublicKey.findProgramAddressSync(
    [Buffer.from("delegation"), session.toBuffer()],
    DELEGATION_PROGRAM,
  )[0];
  const metadata = PublicKey.findProgramAddressSync(
    [Buffer.from("delegation-metadata"), session.toBuffer()],
    DELEGATION_PROGRAM,
  )[0];
  const sdkBuffer = sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(session, PROGRAM_ID);
  const sdkRecord = sdk.delegationRecordPdaFromDelegatedAccount(session);
  const sdkMetadata = sdk.delegationMetadataPdaFromDelegatedAccount(session);
  if (!buffer.equals(sdkBuffer) || !record.equals(sdkRecord) || !metadata.equals(sdkMetadata)) {
    throw new Error("delegation pda helpers disagree with the documented seeds");
  }
  const clue = Buffer.from("m1-refund-probe");
  const clueLen = Buffer.alloc(4);
  clueLen.writeUInt32LE(clue.length);
  const data = Buffer.concat([
    IX.initialize_and_delegate,
    u64(id),
    i64(expiresAt),
    u64(PRIZE),
    clueLen,
    clue,
  ]);
  const keys = [
    writable(payer.publicKey, true),
    writable(challenge),
    writable(buffer),
    writable(record),
    writable(metadata),
    writable(session),
    readonly(vaultAuthority),
    writable(creatorAta),
    writable(vaultAta),
    readonly(mint),
    readonly(VALIDATOR),
    readonly(TOKEN_PROGRAM),
    readonly(ATA_PROGRAM),
    readonly(SystemProgram.programId),
    readonly(PROGRAM_ID),
    readonly(DELEGATION_PROGRAM),
  ];
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data });
}

function refundIx(id, mint, vaultAta, destination) {
  const data = Buffer.concat([IX.refund, u64(id)]);
  const keys = [
    readonly(payer.publicKey, true),
    writable(pda("challenge", id)),
    readonly(pda("vault", id)),
    writable(vaultAta),
    writable(destination),
    readonly(mint),
    readonly(TOKEN_PROGRAM),
  ];
  const names = idl.instructions.find((entry) => entry.name === "refund").accounts.map((a) => a.name);
  if (names.includes("session")) {
    throw new Error("refund IDL includes session");
  }
  if (names.length !== keys.length) {
    throw new Error(`refund account count ${keys.length} != idl ${names.length}`);
  }
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data });
}

function finalizeIx(id) {
  const data = Buffer.concat([IX.finalize, u64(id)]);
  const keys = [
    readonly(payer.publicKey, true),
    writable(pda("challenge", id)),
    readonly(pda("session", id)),
  ];
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data });
}

async function balanceOf(pubkey) {
  const info = await connection.getAccountInfo(pubkey);
  if (!info) return 0n;
  return spl.unpackAccount(pubkey, info).amount;
}

async function main() {
  const refundNames = idl.instructions.find((entry) => entry.name === "refund").accounts.map((a) => a.name);
  report.refundAccounts = refundNames;
  if (refundNames.includes("session")) throw new Error("refund requires session");

  const versions = {
    solana: execFileSync("solana", ["--version"], { encoding: "utf8" }).trim(),
    anchor: execFileSync("anchor", ["--version"], { encoding: "utf8" }).trim(),
    rustc: execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim(),
    node: process.version,
    web3: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@solana/web3.js/package.json"), "utf8")).version,
    splToken: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@solana/spl-token/package.json"), "utf8")).version,
    sdk: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@magicblock-labs/ephemeral-rollups-sdk/package.json"), "utf8")).version,
  };
  report.versions = versions;
  flush();

  const now = await clockUnix();
  const challengeId = BigInt(Date.now());
  const expiresAt = now + BigInt(DEADLINE_OFFSET_SEC);
  report.challengeId = challengeId.toString();
  report.expiresAt = expiresAt.toString();
  report.clockAtStart = now.toString();

  const mint = await spl.createMint(connection, payer, payer.publicKey, null, 0);
  const creatorAta = await spl.getOrCreateAssociatedTokenAccount(
    connection,
    payer,
    mint,
    payer.publicKey,
  );
  await spl.mintTo(connection, payer, mint, creatorAta.address, payer, PRIZE);
  const decoy = Keypair.generate();
  const decoyAta = await spl.getOrCreateAssociatedTokenAccount(
    connection,
    payer,
    mint,
    decoy.publicKey,
  );
  const vaultAuthority = pda("vault", challengeId);
  const vault = spl.getAssociatedTokenAddressSync(mint, vaultAuthority, true);
  const challenge = pda("challenge", challengeId);
  const session = pda("session", challengeId);
  report.addresses = {
    mint: mint.toBase58(),
    creator: payer.publicKey.toBase58(),
    creatorAta: creatorAta.address.toBase58(),
    decoy: decoy.publicKey.toBase58(),
    decoyAta: decoyAta.address.toBase58(),
    challenge: challenge.toBase58(),
    session: session.toBase58(),
    vaultAuthority: vaultAuthority.toBase58(),
    vault: vault.toBase58(),
    delegationProgram: DELEGATION_PROGRAM.toBase58(),
    validator: VALIDATOR.toBase58(),
  };
  flush();
  console.log(JSON.stringify(report.addresses, null, 2));

  const beforeInitCreator = await balanceOf(creatorAta.address);
  report.mintedToCreator = beforeInitCreator.toString();

  await submit(
    "initialize_and_delegate",
    initIx(challengeId, expiresAt, mint, creatorAta.address, vault),
    true,
  );

  const accounts = {
    challenge,
    session,
    vault,
    creatorAta: creatorAta.address,
    decoyAta: decoyAta.address,
  };
  const afterInit = await snapshot("after_init", accounts);
  if (afterInit.challenge.owner !== PROGRAM_ID.toBase58()) {
    throw new Error(`challenge owner ${afterInit.challenge.owner}`);
  }
  if (afterInit.session.owner !== DELEGATION_PROGRAM.toBase58()) {
    throw new Error(`session owner ${afterInit.session.owner}`);
  }
  if (afterInit.vault.owner !== TOKEN_PROGRAM.toBase58()) {
    throw new Error(`vault program owner ${afterInit.vault.owner}`);
  }
  if (afterInit.vault.tokenDelegate !== null) {
    throw new Error("vault has an spl delegate");
  }
  if (afterInit.vault.tokenAmount !== PRIZE.toString()) {
    throw new Error(`vault amount ${afterInit.vault.tokenAmount}`);
  }
  if (afterInit.challenge.challenge.status !== 1) {
    throw new Error(`status ${afterInit.challenge.challenge.status}`);
  }

  const beforeA = {
    vault: await balanceOf(vault),
    creator: await balanceOf(creatorAta.address),
  };
  const testA = await submit(
    "A_refund_before_deadline",
    refundIx(challengeId, mint, vault, creatorAta.address),
    false,
  );
  const afterA = {
    vault: await balanceOf(vault),
    creator: await balanceOf(creatorAta.address),
  };
  report.tests.A = {
    expected: "rejected, no token movement",
    errorCode: testA.errorCode,
    errorNumber: testA.errorNumber,
    signature: testA.signature,
    balancesBefore: objectStrings(beforeA),
    balancesAfter: objectStrings(afterA),
    unchanged: beforeA.vault === afterA.vault && beforeA.creator === afterA.creator,
    pass: Boolean(testA.errorCode?.includes("NotExpired")) && beforeA.vault === afterA.vault,
  };

  const beforeE1 = {
    vault: await balanceOf(vault),
    creator: await balanceOf(creatorAta.address),
  };
  const testE1 = await submit(
    "E_unrelated_vault",
    refundIx(challengeId, mint, decoyAta.address, creatorAta.address),
    false,
  );
  const afterE1 = {
    vault: await balanceOf(vault),
    creator: await balanceOf(creatorAta.address),
  };
  report.tests.E_vault = {
    expected: "rejected by vault constraint",
    errorCode: testE1.errorCode,
    errorNumber: testE1.errorNumber,
    signature: testE1.signature,
    unchanged: beforeE1.vault === afterE1.vault && beforeE1.creator === afterE1.creator,
    pass: Boolean(testE1.errorCode?.includes("VaultMismatch")) && beforeE1.vault === afterE1.vault,
  };

  const testE2 = await submit(
    "E_unrelated_destination",
    refundIx(challengeId, mint, vault, decoyAta.address),
    false,
  );
  const afterE2Vault = await balanceOf(vault);
  const afterE2Decoy = await balanceOf(decoyAta.address);
  report.tests.E_destination = {
    expected: "rejected by destination constraint",
    errorCode: testE2.errorCode,
    errorNumber: testE2.errorNumber,
    signature: testE2.signature,
    decoyBalance: afterE2Decoy.toString(),
    vaultBalance: afterE2Vault.toString(),
    pass: Boolean(testE2.errorCode?.includes("BadDestination"))
      && afterE2Vault === PRIZE
      && afterE2Decoy === 0n,
  };

  const sessionBeforeWait = await connection.getAccountInfo(session);
  report.sessionOwnerBeforeRefund = sessionBeforeWait.owner.toBase58();

  let waited = 0;
  while ((await clockUnix()) < expiresAt) {
    await sleep(5000);
    waited += 5;
    if (waited > DEADLINE_OFFSET_SEC + 60) {
      throw new Error("clock did not reach the deadline");
    }
  }
  report.clockAtRefund = (await clockUnix()).toString();

  const sessionAtRefund = await connection.getAccountInfo(session);
  if (!sessionAtRefund.owner.equals(DELEGATION_PROGRAM)) {
    throw new Error(`session left delegation before refund: ${sessionAtRefund.owner.toBase58()}`);
  }

  const beforeB = {
    vault: await balanceOf(vault),
    creator: await balanceOf(creatorAta.address),
  };
  const testB = await submit(
    "B_refund_while_delegated",
    refundIx(challengeId, mint, vault, creatorAta.address),
    true,
  );
  const afterB = await snapshot("after_refund", accounts);
  const afterBalances = {
    vault: await balanceOf(vault),
    creator: await balanceOf(creatorAta.address),
  };
  report.tests.B = {
    expected: "refund prize to creator, session still delegated",
    signature: testB.signature,
    balancesBefore: objectStrings(beforeB),
    balancesAfter: objectStrings(afterBalances),
    sessionOwner: afterB.session.owner,
    challengeStatus: afterB.challenge.challenge.status,
    pass: afterBalances.vault === beforeB.vault - PRIZE
      && afterBalances.creator === beforeB.creator + PRIZE
      && afterB.session.owner === DELEGATION_PROGRAM.toBase58()
      && afterB.challenge.challenge.status === 4
      && afterB.challenge.owner === PROGRAM_ID.toBase58(),
  };
  report.tests.F = {
    expected: "exactly 1000 tokens return to the creator",
    prize: PRIZE.toString(),
    vaultDelta: (afterBalances.vault - beforeB.vault).toString(),
    creatorDelta: (afterBalances.creator - beforeB.creator).toString(),
    pass: afterBalances.vault - beforeB.vault === -PRIZE
      && afterBalances.creator - beforeB.creator === PRIZE,
  };

  const testC = await submit(
    "C_second_refund",
    refundIx(challengeId, mint, vault, creatorAta.address),
    false,
  );
  const afterC = {
    vault: await balanceOf(vault),
    creator: await balanceOf(creatorAta.address),
  };
  report.tests.C = {
    expected: "rejected, no additional movement",
    errorCode: testC.errorCode,
    errorNumber: testC.errorNumber,
    signature: testC.signature,
    balances: objectStrings(afterC),
    pass: Boolean(testC.errorCode?.includes("AlreadyRefunded"))
      && afterC.vault === afterBalances.vault
      && afterC.creator === afterBalances.creator,
  };

  const testD = await submit(
    "D_finalize_after_refund",
    finalizeIx(challengeId),
    false,
  );
  const afterD = await snapshot("after_finalize_attempt", accounts);
  report.tests.D = {
    expected: "rejected because the challenge is refunded",
    errorCode: testD.errorCode,
    errorNumber: testD.errorNumber,
    signature: testD.signature,
    status: afterD.challenge.challenge.status,
    sessionOwner: afterD.session.owner,
    pass: Boolean(testD.errorCode?.includes("AlreadyRefunded"))
      && afterD.challenge.challenge.status === 4
      && afterD.session.owner === DELEGATION_PROGRAM.toBase58()
      && afterD.vault.tokenAmount === "0",
  };

  const results = ["A", "E_vault", "E_destination", "B", "C", "D", "F"].map((name) => ({
    name,
    pass: report.tests[name].pass,
  }));
  report.verdict = results.every((row) => row.pass) ? "PASS" : "FAIL";
  report.results = results;
  report.finishedAt = new Date().toISOString();
  flush();
  console.log(JSON.stringify(results, null, 2));
  console.log(report.verdict);
  if (report.verdict !== "PASS") process.exitCode = 1;
}

function objectStrings(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.toString()]));
}

async function correctVault() {
  const prior = JSON.parse(readFileSync(join(EVIDENCE, "run.json"), "utf8"));
  Object.assign(report, prior);
  const id = prior.challengeId;
  const mint = new PublicKey(prior.addresses.mint);
  const decoyAta = new PublicKey(prior.addresses.decoyAta);
  const creatorAta = new PublicKey(prior.addresses.creatorAta);
  const vault = new PublicKey(prior.addresses.vault);
  const before = {
    vault: await balanceOf(vault),
    creator: await balanceOf(creatorAta),
    decoy: await balanceOf(decoyAta),
  };
  const row = await submit(
    "E_unrelated_vault_distinct",
    refundIx(id, mint, decoyAta, creatorAta),
    false,
  );
  const after = {
    vault: await balanceOf(vault),
    creator: await balanceOf(creatorAta),
    decoy: await balanceOf(decoyAta),
  };
  report.tests.E_vault.note = "First attempt passed the creator token account as both vault and destination. Anchor rejected that duplicate before the vault-address constraint ran.";
  report.tests.E_vault_distinct = {
    expected: "rejected because the vault is not this challenge's vault",
    errorCode: row.errorCode,
    errorNumber: row.errorNumber,
    signature: row.signature,
    balancesBefore: objectStrings(before),
    balancesAfter: objectStrings(after),
    pass: Boolean(row.errorCode?.includes("VaultMismatch"))
      && before.vault === after.vault
      && before.creator === after.creator
      && before.decoy === after.decoy,
  };
  const names = ["A", "E_vault_distinct", "E_destination", "B", "C", "D", "F"];
  report.results = names.map((name) => ({ name, pass: report.tests[name].pass }));
  report.verdict = report.results.every((entry) => entry.pass) ? "PASS" : "FAIL";
  report.correctedAt = new Date().toISOString();
  flush();
  console.log(JSON.stringify(report.tests.E_vault_distinct, null, 2));
  console.log(report.verdict);
  if (report.verdict !== "PASS") process.exitCode = 1;
}

const entry = process.argv.includes("--correct-vault") ? correctVault : main;
entry().catch((error) => {
  report.fatal = String(error?.stack || error);
  flush();
  console.error(error);
  process.exit(1);
});
