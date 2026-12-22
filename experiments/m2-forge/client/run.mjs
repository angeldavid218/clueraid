/**
 * Devnet run for M2. Not the ClueRaid client.
 * Shows that one instruction creates and delegates Session, and that L1
 * gameplay stubs cannot write a winner while that delegation holds.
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
const PROGRAM_ID = new PublicKey("GQkqkJcNqLsLBBDSUXVwTpzHQPxMhtmUNNBRuP9tCbUT");
const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const TEE_VALIDATOR = new PublicKey("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
const DEFAULT_VALIDATOR = new PublicKey("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");
const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
const CLOCK = new PublicKey("SysvarC1ock11111111111111111111111111111111");
const TOKEN_PROGRAM = spl.TOKEN_PROGRAM_ID;
const ATA_PROGRAM = spl.ASSOCIATED_TOKEN_PROGRAM_ID;
const PRIZE = 1000n;
const DEADLINE_OFFSET_SEC = 180n;
const DEFAULT_WINNER = "11111111111111111111111111111111";

const idl = JSON.parse(readFileSync(join(ROOT, "target/idl/m2_forge.json"), "utf8"));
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

function ixAccounts(name) {
  return idl.instructions.find((entry) => entry.name === name).accounts;
}

function instruction(name, data, accountMap) {
  const accounts = ixAccounts(name);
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

async function clockUnix() {
  const info = await connection.getAccountInfo(CLOCK);
  if (!info) throw new Error("clock sysvar missing");
  return info.data.readBigInt64LE(32);
}

async function submit(label, ix, expectOk, extraSigners = []) {
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const tx = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
      ix,
    );
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = payer.publicKey;
    tx.sign(payer, ...extraSigners);
    try {
      const signature = await connection.sendRawTransaction(tx.serialize(), {
        skipPreflight: true,
        maxRetries: 5,
      });
      try {
        await connection.confirmTransaction(
          { signature, blockhash, lastValidBlockHeight },
          "confirmed",
        );
      } catch (confirmError) {
        const text = JSON.stringify(confirmError);
        if (text.includes("block height exceeded") || text.includes("Blockhash not found")) {
          throw confirmError;
        }
      }
      let fetched = null;
      for (let look = 0; look < 8; look += 1) {
        fetched = await connection.getTransaction(signature, {
          commitment: "confirmed",
          maxSupportedTransactionVersion: 1,
        });
        if (fetched) break;
        await sleep(1000);
      }
      if (!fetched) throw new Error(`transaction ${signature} was not found`);
      const file = `tx_${label.replaceAll(/[^a-z0-9]+/gi, "_").toLowerCase()}.json`;
      writeFileSync(join(EVIDENCE, file), JSON.stringify(fetched, null, 2));
      const logs = fetched?.meta?.logMessages || [];
      const err = fetched?.meta?.err ?? null;
      const row = {
        label,
        signature,
        slot: fetched?.slot ?? null,
        ok: err == null,
        err,
        ...anchorError(logs),
        file,
        logs: logs.slice(0, 50),
      };
      report.steps.push(row);
      flush();
      console.log(row.ok ? "OK" : "FAIL", label, signature, row.errorCode || JSON.stringify(row.err));
      if (expectOk !== row.ok) {
        throw new Error(`${label} expected ok=${expectOk} but ok=${row.ok}`);
      }
      return row;
    } catch (error) {
      lastError = error;
      const text = String(error?.message || error);
      if (text.includes("expected ok=")) throw error;
      console.log("RETRY", label, attempt, text.slice(0, 180));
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
  offset += 1;
  const contextProbe = buffer[offset];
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
    contextProbe,
  };
}

async function accountView(pubkey) {
  const info = await connection.getAccountInfo(pubkey);
  if (!info) return { exists: false, owner: null, lamports: 0, dataLength: 0 };
  return {
    exists: true,
    owner: info.owner.toBase58(),
    lamports: info.lamports,
    dataLength: info.data.length,
    data: info.data,
  };
}

async function balanceOf(pubkey) {
  const info = await connection.getAccountInfo(pubkey);
  if (!info) return 0n;
  return spl.unpackAccount(pubkey, info).amount;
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

function initData(id, expiresAt) {
  const clue = Buffer.from("m2-forge-probe");
  const clueLen = Buffer.alloc(4);
  clueLen.writeUInt32LE(clue.length);
  return Buffer.concat([
    IX.initialize_and_delegate,
    u64(id),
    i64(expiresAt),
    u64(PRIZE),
    clueLen,
    clue,
  ]);
}

function initAccounts(id, mint, creatorAta, vaultAta, validator) {
  const session = pda("session", id);
  return {
    creator: payer.publicKey,
    challenge: pda("challenge", id),
    buffer_session: sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(session, PROGRAM_ID),
    delegation_record_session: sdk.delegationRecordPdaFromDelegatedAccount(session),
    delegation_metadata_session: sdk.delegationMetadataPdaFromDelegatedAccount(session),
    session,
    vault_authority: pda("vault", id),
    creator_token: creatorAta,
    vault: vaultAta,
    mint,
    validator,
    token_program: TOKEN_PROGRAM,
    associated_token_program: ATA_PROGRAM,
    system_program: SystemProgram.programId,
    owner_program: PROGRAM_ID,
    delegation_program: DELEGATION_PROGRAM,
  };
}

function ownerGateIx(name, id) {
  return instruction(name, Buffer.concat([IX[name], u64(id)]), {
    payer: payer.publicKey,
    challenge: pda("challenge", id),
    session: pda("session", id),
  });
}

function unchanged(before, after) {
  return before.vault === after.vault
    && before.creator === after.creator
    && before.status === after.status
    && before.winner === after.winner
    && before.probe === after.probe
    && before.sessionOwner === after.sessionOwner;
}

async function money(id, vault, creatorAta) {
  const challengeInfo = await accountView(pda("challenge", id));
  const sessionInfo = await accountView(pda("session", id));
  const decoded = challengeInfo.exists ? decodeChallenge(challengeInfo.data) : null;
  return {
    vault: (await balanceOf(vault)).toString(),
    creator: (await balanceOf(creatorAta)).toString(),
    status: decoded ? decoded.status : null,
    winner: decoded ? decoded.winner : null,
    probe: decoded ? decoded.contextProbe : null,
    sessionOwner: sessionInfo.owner,
    sessionLength: sessionInfo.dataLength,
    challengeExists: challengeInfo.exists,
  };
}

async function main() {
  const names = idl.instructions.map((entry) => entry.name).sort();
  const expectedNames = [
    "experimental_magic_context_probe",
    "experimental_sanitize",
    "experimental_seal_answer",
    "experimental_submit_guess",
    "finalize",
    "initialize_and_delegate",
    "refund",
  ];
  report.instructionNames = names;
  report.tests.no_undelegated_creator = {
    expected: "IDL has no instruction that creates a session without delegating it",
    actual: names,
    pass: JSON.stringify(names) === JSON.stringify(expectedNames),
  };
  const refundNames = ixAccounts("refund").map((account) => account.name);
  report.refundAccounts = refundNames;
  report.tests.refund_omits_session = {
    pass: !refundNames.includes("session"),
    accounts: refundNames,
  };
  for (const name of ["experimental_seal_answer", "experimental_submit_guess", "experimental_sanitize", "finalize"]) {
    const accounts = ixAccounts(name).map((account) => account.name);
    if (accounts.includes("magic_context") || accounts.includes("magic_program")) {
      throw new Error(`${name} includes a magic context account, so its failure would be ambiguous`);
    }
  }
  const probeAccounts = ixAccounts("experimental_magic_context_probe").map((account) => account.name);
  if (probeAccounts.includes("session")) {
    throw new Error("magic context probe loads session");
  }

  report.versions = {
    solana: execFileSync("solana", ["--version"], { encoding: "utf8" }).trim(),
    anchor: execFileSync("anchor", ["--version"], { encoding: "utf8" }).trim(),
    rustc: execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim(),
    node: process.version,
    web3: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@solana/web3.js/package.json"), "utf8")).version,
    splToken: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@solana/spl-token/package.json"), "utf8")).version,
    sdk: JSON.parse(readFileSync(join(ROOT, "client/node_modules/@magicblock-labs/ephemeral-rollups-sdk/package.json"), "utf8")).version,
  };

  const magicInfo = await accountView(MAGIC_CONTEXT);
  report.magicContextOnL1 = {
    address: MAGIC_CONTEXT.toBase58(),
    exists: magicInfo.exists,
    owner: magicInfo.owner,
    expectedOwner: MAGIC_PROGRAM.toBase58(),
  };
  flush();

  const now = await clockUnix();
  const challengeId = BigInt(Date.now());
  const expiresAt = now + DEADLINE_OFFSET_SEC;
  report.challengeId = challengeId.toString();
  report.expiresAt = expiresAt.toString();
  report.clockAtStart = now.toString();

  const mint = await spl.createMint(connection, payer, payer.publicKey, null, 0);
  const creatorAta = await spl.getOrCreateAssociatedTokenAccount(connection, payer, mint, payer.publicKey);
  await spl.mintTo(connection, payer, mint, creatorAta.address, payer, PRIZE);
  const vaultAuthority = pda("vault", challengeId);
  const vault = spl.getAssociatedTokenAddressSync(mint, vaultAuthority, true);
  report.addresses = {
    mint: mint.toBase58(),
    creator: payer.publicKey.toBase58(),
    creatorAta: creatorAta.address.toBase58(),
    challenge: pda("challenge", challengeId).toBase58(),
    session: pda("session", challengeId).toBase58(),
    vaultAuthority: vaultAuthority.toBase58(),
    vault: vault.toBase58(),
    delegationProgram: DELEGATION_PROGRAM.toBase58(),
    teeValidator: TEE_VALIDATOR.toBase58(),
    defaultValidator: DEFAULT_VALIDATOR.toBase58(),
  };
  flush();

  const attacker = Keypair.generate();
  report.addresses.attackerValidator = attacker.publicKey.toBase58();

  async function rejectedInit(label, validator, omitValidator) {
    const before = await money(challengeId, vault, creatorAta.address);
    const map = initAccounts(challengeId, mint, creatorAta.address, vault, validator);
    let ix = instruction("initialize_and_delegate", initData(challengeId, expiresAt), map);
    if (omitValidator) {
      ix = new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: ix.keys.filter((key) => !key.pubkey.equals(validator)),
        data: ix.data,
      });
    }
    const row = await submit(label, ix, false);
    const after = await money(challengeId, vault, creatorAta.address);
    const record = await accountView(sdk.delegationRecordPdaFromDelegatedAccount(pda("session", challengeId)));
    report.tests[label] = {
      expected: "rejected before a session or challenge exists",
      errorCode: row.errorCode,
      errorNumber: row.errorNumber,
      custom: row.custom,
      err: row.err,
      signature: row.signature,
      before,
      after,
      delegationRecordExists: record.exists,
      pass: !after.challengeExists
        && after.creator === before.creator
        && after.vault === "0"
        && !record.exists
        && row.ok === false,
    };
    flush();
  }

  await rejectedInit("default_validator", DEFAULT_VALIDATOR, false);
  await rejectedInit("attacker_validator", attacker.publicKey, false);
  await rejectedInit("omitted_validator", TEE_VALIDATOR, true);

  const beforeInit = await money(challengeId, vault, creatorAta.address);
  const initRow = await submit(
    "initialize_and_delegate",
    instruction(
      "initialize_and_delegate",
      initData(challengeId, expiresAt),
      initAccounts(challengeId, mint, creatorAta.address, vault, TEE_VALIDATOR),
    ),
    true,
  );
  const afterInit = await snapshot("after_init", {
    challenge: pda("challenge", challengeId),
    session: pda("session", challengeId),
    vault,
    creatorAta: creatorAta.address,
  });
  const session = pda("session", challengeId);
  const recordInfo = await connection.getAccountInfo(sdk.delegationRecordPdaFromDelegatedAccount(session));
  const metadataInfo = await connection.getAccountInfo(sdk.delegationMetadataPdaFromDelegatedAccount(session));
  const recordAuthority = recordInfo ? new PublicKey(recordInfo.data.subarray(8, 40)).toBase58() : null;
  const recordOwner = recordInfo ? new PublicKey(recordInfo.data.subarray(40, 72)).toBase58() : null;
  const teeBytes = TEE_VALIDATOR.toBytes();
  const defaultBytes = DEFAULT_VALIDATOR.toBytes();
  const contains = (data, needle) => {
    if (!data) return false;
    const hay = Buffer.from(data);
    const pin = Buffer.from(needle);
    return hay.includes(pin);
  };
  report.delegation = {
    record: recordInfo ? recordInfo.owner.toBase58() : null,
    recordAuthority,
    recordOwner,
    recordLamports: recordInfo ? recordInfo.lamports : 0,
    metadataOwner: metadataInfo ? metadataInfo.owner.toBase58() : null,
    metadataLength: metadataInfo ? metadataInfo.data.length : 0,
    teeInRecord: contains(recordInfo?.data, teeBytes),
    defaultInRecord: contains(recordInfo?.data, defaultBytes),
    teeInMetadata: contains(metadataInfo?.data, teeBytes),
    defaultInMetadata: contains(metadataInfo?.data, defaultBytes),
  };
  report.tests.atomic_init = {
    expected: "one transaction delegates session to the TEE identity",
    signature: initRow.signature,
    slot: initRow.slot,
    challengeOwner: afterInit.challenge.owner,
    sessionOwner: afterInit.session.owner,
    vaultOwner: afterInit.vault.owner,
    vaultDelegate: afterInit.vault.tokenDelegate,
    vaultAmount: afterInit.vault.tokenAmount,
    creatorAmount: afterInit.creatorAta.tokenAmount,
    status: afterInit.challenge.challenge.status,
    winner: afterInit.challenge.challenge.winner,
    recordAuthority,
    pass: initRow.ok
      && afterInit.challenge.owner === PROGRAM_ID.toBase58()
      && afterInit.session.owner === DELEGATION_PROGRAM.toBase58()
      && afterInit.session.dataLength === 627
      && afterInit.vault.owner === TOKEN_PROGRAM.toBase58()
      && afterInit.vault.tokenDelegate === null
      && afterInit.vault.tokenAmount === "1000"
      && afterInit.creatorAta.tokenAmount === "0"
      && afterInit.challenge.challenge.status === 1
      && afterInit.challenge.challenge.winner === DEFAULT_WINNER
      && recordAuthority === TEE_VALIDATOR.toBase58()
      && recordOwner === PROGRAM_ID.toBase58()
      && beforeInit.creator === "1000",
  };
  flush();

  const attacks = [
    ["seal_answer", "experimental_seal_answer"],
    ["submit_guess", "experimental_submit_guess"],
    ["sanitize", "experimental_sanitize"],
    ["finalize", "finalize"],
  ];
  for (const [label, name] of attacks) {
    const before = await money(challengeId, vault, creatorAta.address);
    const row = await submit(label, ownerGateIx(name, challengeId), false);
    const after = await money(challengeId, vault, creatorAta.address);
    const ownerError = Boolean(
      row.custom?.includes("0xbbf")
      || row.errorCode?.includes("AccountOwnedByWrongProgram")
      || JSON.stringify(row.err)?.includes("3007"),
    );
    report.tests[label] = {
      gate: "session owner. MagicContext is not an account of this instruction.",
      expected: "AccountOwnedByWrongProgram, no state change",
      errorCode: row.errorCode,
      errorNumber: row.errorNumber,
      custom: row.custom,
      err: row.err,
      signature: row.signature,
      ownerError,
      before,
      after,
      pass: ownerError && unchanged(before, after) && after.status === 1 && after.winner === DEFAULT_WINNER && after.vault === "1000",
    };
    flush();
  }

  const beforeProbe = await money(challengeId, vault, creatorAta.address);
  const probeRow = await submit(
    "magic_context_probe",
    instruction("experimental_magic_context_probe", Buffer.concat([IX.experimental_magic_context_probe, u64(challengeId)]), {
      payer: payer.publicKey,
      challenge: pda("challenge", challengeId),
      magic_context: MAGIC_CONTEXT,
    }),
    false,
  );
  const afterProbe = await money(challengeId, vault, creatorAta.address);
  const contextError = Boolean(probeRow.errorCode?.includes("MagicContextRejected") || probeRow.errorCode?.includes("WrongMagicContext"));
  report.tests.magic_context_probe = {
    gate: "magic context account. Session is not an account of this instruction.",
    note: "This rejects the L1 call. It does not show that the same instruction succeeds on the TEE.",
    experimental: true,
    errorCode: probeRow.errorCode,
    errorNumber: probeRow.errorNumber,
    custom: probeRow.custom,
    err: probeRow.err,
    signature: probeRow.signature,
    contextError,
    before: beforeProbe,
    after: afterProbe,
    pass: contextError && unchanged(beforeProbe, afterProbe) && afterProbe.probe === 0,
  };
  flush();

  const beforeUndelegate = await money(challengeId, vault, creatorAta.address);
  const undelegate = new TransactionInstruction({
    programId: DELEGATION_PROGRAM,
    keys: [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: session, isSigner: false, isWritable: true },
      { pubkey: PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: sdk.undelegateBufferPdaFromDelegatedAccount(session), isSigner: false, isWritable: true },
      { pubkey: sdk.commitStatePdaFromDelegatedAccount(session), isSigner: false, isWritable: false },
      { pubkey: sdk.commitRecordPdaFromDelegatedAccount(session), isSigner: false, isWritable: false },
      { pubkey: sdk.delegationRecordPdaFromDelegatedAccount(session), isSigner: false, isWritable: true },
      { pubkey: sdk.delegationMetadataPdaFromDelegatedAccount(session), isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: false, isWritable: true },
      { pubkey: sdk.feesVaultPda(), isSigner: false, isWritable: true },
      { pubkey: sdk.validatorFeesVaultPdaFromValidator(payer.publicKey), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([3, 0, 0, 0, 0, 0, 0, 0]),
  });
  const undelegateRow = await submit("direct_l1_undelegate", undelegate, false);
  const afterUndelegate = await money(challengeId, vault, creatorAta.address);
  report.tests.direct_l1_undelegate = {
    gate: "delegation program Undelegate, signed by the payer rather than the TEE validator",
    note: "A direct call to the delegation program. Not a gameplay instruction.",
    errorCode: undelegateRow.errorCode,
    errorNumber: undelegateRow.errorNumber,
    custom: undelegateRow.custom,
    err: undelegateRow.err,
    signature: undelegateRow.signature,
    logs: undelegateRow.logs,
    before: beforeUndelegate,
    after: afterUndelegate,
    pass: undelegateRow.ok === false
      && unchanged(beforeUndelegate, afterUndelegate)
      && afterUndelegate.sessionOwner === DELEGATION_PROGRAM.toBase58()
      && afterUndelegate.status === 1
      && afterUndelegate.winner === DEFAULT_WINNER
      && afterUndelegate.vault === "1000",
  };
  flush();

  const deadline = expiresAt;
  while ((await clockUnix()) < deadline + 2n) {
    await sleep(5000);
  }
  report.clockAtRefund = (await clockUnix()).toString();
  const beforeRefund = await money(challengeId, vault, creatorAta.address);
  const refundRow = await submit(
    "refund",
    instruction("refund", Buffer.concat([IX.refund, u64(challengeId)]), {
      payer: payer.publicKey,
      challenge: pda("challenge", challengeId),
      vault_authority: vaultAuthority,
      vault,
      destination: creatorAta.address,
      mint,
      token_program: TOKEN_PROGRAM,
    }),
    true,
  );
  const afterRefund = await snapshot("after_refund", {
    challenge: pda("challenge", challengeId),
    session: pda("session", challengeId),
    vault,
    creatorAta: creatorAta.address,
  });
  report.tests.refund = {
    expected: "prize returns while session stays delegated",
    signature: refundRow.signature,
    before: beforeRefund,
    vaultAfter: afterRefund.vault.tokenAmount,
    creatorAfter: afterRefund.creatorAta.tokenAmount,
    status: afterRefund.challenge.challenge.status,
    sessionOwner: afterRefund.session.owner,
    pass: refundRow.ok
      && afterRefund.vault.tokenAmount === "0"
      && afterRefund.creatorAta.tokenAmount === "1000"
      && afterRefund.challenge.challenge.status === 4
      && afterRefund.session.owner === DELEGATION_PROGRAM.toBase58(),
  };

  const results = Object.entries(report.tests).map(([name, test]) => ({ name, pass: Boolean(test.pass) }));
  report.results = results;
  report.verdict = results.every((entry) => entry.pass) ? "PASS" : "FAIL";
  report.finishedAt = new Date().toISOString();
  flush();
  console.log(report.verdict);
  console.log(results.map((entry) => `${entry.pass ? "PASS" : "FAIL"} ${entry.name}`).join("\n"));
  if (report.verdict !== "PASS") process.exitCode = 1;
}

async function recover() {
  if (!report.addresses || !report.challengeId || !report.expiresAt) return;
  const id = BigInt(report.challengeId);
  const view = await accountView(pda("challenge", id));
  if (!view.exists) return;
  const decoded = decodeChallenge(view.data);
  if (decoded.status !== 1) return;
  while ((await clockUnix()) < BigInt(report.expiresAt) + 2n) {
    await sleep(5000);
  }
  await submit(
    "refund_recover",
    instruction("refund", Buffer.concat([IX.refund, u64(id)]), {
      payer: payer.publicKey,
      challenge: pda("challenge", id),
      vault_authority: new PublicKey(report.addresses.vaultAuthority),
      vault: new PublicKey(report.addresses.vault),
      destination: new PublicKey(report.addresses.creatorAta),
      mint: new PublicKey(report.addresses.mint),
      token_program: TOKEN_PROGRAM,
    }),
    true,
  );
  report.recovered = true;
  flush();
}

main()
  .catch(async (error) => {
    report.fatal = String(error?.stack || error);
    flush();
    console.error(error);
    try {
      await recover();
    } catch (recoverError) {
      report.recoverError = String(recoverError?.stack || recoverError);
      flush();
      console.error(recoverError);
    }
    process.exit(1);
  });
