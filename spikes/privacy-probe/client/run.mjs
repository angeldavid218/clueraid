/**
 * Devnet confidentiality probe. Not the ClueRaid game client.
 * Reads throwaway keypairs from ../keys and writes evidence JSON.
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

const {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  ComputeBudgetProgram,
  sendAndConfirmTransaction,
} = web3;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = join(ROOT, "evidence");
mkdirSync(EVIDENCE, { recursive: true });

const DEVNET = "https://api.devnet.solana.com";
const TEE = "https://devnet-tee.magicblock.app";
const PROGRAM_ID = new PublicKey("4cTjMmkrHZTWrwEwxoxuqLSh7SWgNKfnNQHV726fLkee");
const VALIDATOR = new PublicKey("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
const PERMISSION_PROGRAM = new PublicKey("ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1");
const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");
const MAGIC_VAULT = new PublicKey("MagicVau1t999999999999999999999999999999999");
const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const SYSTEM_PROGRAM = new PublicKey("11111111111111111111111111111111");

const IX = {
  initialize: Buffer.from([175, 175, 109, 31, 13, 152, 155, 237]),
  delegate: Buffer.from([90, 147, 75, 178, 85, 88, 4, 137]),
  init_permission: Buffer.from([66, 14, 153, 250, 187, 36, 179, 236]),
  set_access: Buffer.from([184, 66, 183, 126, 28, 4, 110, 14]),
  write_secret: Buffer.from([100, 179, 39, 172, 184, 98, 181, 130]),
  check_secret: Buffer.from([17, 32, 156, 128, 255, 218, 215, 30]),
  undelegate: Buffer.from([131, 148, 180, 198, 91, 104, 42, 238]),
};

const FLAGS = {
  AUTHORITY: 1,
  TX_LOGS: 2,
  TX_BALANCES: 4,
  TX_MESSAGE: 8,
  ACCOUNT_SIGNATURES: 16,
};

const SECRET = Buffer.alloc(32);
Buffer.from("CLUERAID-SPIKE-SECRET-17DEC26!!!").copy(SECRET);
const PUBLIC_MARKER = Buffer.alloc(32);
Buffer.from("PUBLIC-CONTROL-MARKER-NOT-SECRET!").copy(PUBLIC_MARKER);

const report = {
  startedAt: new Date().toISOString(),
  secretAscii: SECRET.toString("utf8"),
  steps: [],
};

function loadKeypairFile(file) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file, "utf8"))));
}

function loadKey(name) {
  return loadKeypairFile(join(ROOT, "keys", name));
}

function u64(n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

function encodeMembers(members) {
  const body = Buffer.alloc(4 + members.length * 33);
  body.writeUInt32LE(members.length, 0);
  let o = 4;
  for (const member of members) {
    body.writeUInt8(member.flags, o);
    o += 1;
    member.pubkey.toBuffer().copy(body, o);
    o += 32;
  }
  return body;
}

function probePda(id) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("probe"), u64(id)],
    PROGRAM_ID,
  )[0];
}

function ix(name, keys, data) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys,
    data: Buffer.concat([IX[name], data]),
  });
}

function writable(pubkey, signer = false) {
  return { pubkey, isSigner: signer, isWritable: true };
}
function readonly(pubkey, signer = false) {
  return { pubkey, isSigner: signer, isWritable: false };
}

async function send(connection, feePayer, instructions, signers) {
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    ...instructions,
  );
  const sig = await sendAndConfirmTransaction(connection, tx, [feePayer, ...signers.filter((s) => !s.publicKey.equals(feePayer.publicKey))], {
    commitment: "confirmed",
    skipPreflight: false,
  });
  return sig;
}

function errText(error) {
  const logs = error?.logs || error?.transactionLogs || [];
  return {
    message: String(error?.message || error).slice(0, 1200),
    logs: Array.isArray(logs) ? logs.slice(0, 40) : [],
  };
}

async function trySend(label, connection, feePayer, instructions, signers) {
  try {
    const signature = await send(connection, feePayer, instructions, signers);
    const row = { label, ok: true, signature };
    report.steps.push(row);
    console.log("OK", label, signature);
    return row;
  } catch (error) {
    const row = { label, ok: false, ...errText(error) };
    report.steps.push(row);
    console.log("FAIL", label, row.message.slice(0, 300));
    return row;
  }
}

function containsMarker(buf, marker) {
  if (!buf) return false;
  return Buffer.from(buf).includes(marker);
}

async function readAccount(label, connection, pubkey, marker) {
  try {
    const info = await connection.getAccountInfo(pubkey, "confirmed");
    const row = {
      label,
      ok: true,
      exists: Boolean(info),
      owner: info ? info.owner.toBase58() : null,
      lamports: info ? info.lamports : null,
      dataLength: info ? info.data.length : 0,
      containsSecret: info ? containsMarker(info.data, marker) : false,
      dataBase64: info ? info.data.toString("base64") : null,
    };
    report.steps.push(row);
    console.log("READ", label, row.exists ? row.owner : "missing", "secret", row.containsSecret);
    return row;
  } catch (error) {
    const row = { label, ok: false, ...errText(error) };
    report.steps.push(row);
    console.log("READ FAIL", label, row.message.slice(0, 240));
    return row;
  }
}

function scanValue(value, marker, hits, pathName) {
  if (value == null) return;
  if (typeof value === "string") {
    if (value.includes(marker.toString("utf8").replace(/\0+$/g, ""))) hits.push(pathName + ":utf8");
    try {
      const decoded = Buffer.from(value, "base64");
      if (decoded.length >= 32 && decoded.includes(marker)) hits.push(pathName + ":base64");
    } catch {
      /* not base64 */
    }
    return;
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    if (Buffer.from(value).includes(marker)) hits.push(pathName + ":bytes");
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, i) => scanValue(entry, marker, hits, `${pathName}[${i}]`));
    return;
  }
  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      scanValue(entry, marker, hits, `${pathName}.${key}`);
    }
  }
}

async function inspectTx(label, connection, signature, marker) {
  try {
    const tx = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    const hits = [];
    scanValue(tx, marker, hits, "tx");
    const logs = tx?.meta?.logMessages || [];
    const row = {
      label,
      ok: true,
      found: Boolean(tx),
      err: tx?.meta?.err ?? null,
      logCount: logs.length,
      logs: logs.slice(0, 30),
      markerHits: hits.slice(0, 20),
    };
    report.steps.push(row);
    console.log("TX", label, row.found ? `hits=${row.markerHits.length}` : "not-found");
    if (tx) {
      writeFileSync(join(EVIDENCE, `${label.replace(/[^a-z0-9-_]+/gi, "_")}.json`), JSON.stringify(tx, null, 2));
    }
    return row;
  } catch (error) {
    const row = { label, ok: false, ...errText(error) };
    report.steps.push(row);
    console.log("TX FAIL", label, row.message.slice(0, 240));
    return row;
  }
}

function member(pubkey, flags) {
  return { pubkey, flags };
}

function permissionIx(name, authority, probe, isPrivate, members) {
  const permission = sdk.permissionPdaFromAccount(probe);
  return ix(
    name,
    [
      writable(authority.publicKey, true),
      writable(probe),
      writable(permission),
      readonly(PERMISSION_PROGRAM),
      writable(MAGIC_VAULT),
      readonly(MAGIC_PROGRAM),
    ],
    Buffer.concat([Buffer.from([isPrivate ? 1 : 0]), encodeMembers(members)]),
  );
}

function writeIx(player, probe, secret) {
  return ix("write_secret", [readonly(player.publicKey, true), writable(probe)], secret);
}

function checkIx(player, probe, guess) {
  return ix("check_secret", [readonly(player.publicKey, true), writable(probe)], guess);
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

function flush() {
  writeFileSync(join(EVIDENCE, "run.json"), JSON.stringify(report, null, 2));
}

async function airdrop(pubkey, sol) {
  const connection = new Connection(DEVNET, "confirmed");
  const sig = await connection.requestAirdrop(pubkey, sol * 1_000_000_000);
  const latest = await connection.getLatestBlockhash("confirmed");
  await connection.confirmTransaction(
    { signature: sig, ...latest },
    "confirmed",
  );
  return sig;
}

async function ensureFunds(pubkey, minSol, label) {
  const connection = new Connection(DEVNET, "confirmed");
  let balance = await connection.getBalance(pubkey);
  const min = minSol * 1_000_000_000;
  let attempts = 0;
  while (balance < min && attempts < 6) {
    attempts += 1;
    try {
      const sig = await airdrop(pubkey, 2);
      report.steps.push({ label: `airdrop ${label}`, ok: true, signature: sig, attempt: attempts });
      console.log("AIRDROP", label, sig);
    } catch (error) {
      report.steps.push({ label: `airdrop ${label}`, ok: false, attempt: attempts, ...errText(error) });
      console.log("AIRDROP FAIL", label, String(error.message || error).slice(0, 200));
      await new Promise((r) => setTimeout(r, 2000));
    }
    balance = await connection.getBalance(pubkey);
  }
  report.steps.push({ label: `balance ${label}`, lamports: balance });
  return balance;
}

async function main() {
  const devnet = new Connection(DEVNET, "confirmed");
  const bareTee = new Connection(TEE, "confirmed");
  const throwaway = loadKey("payer.json");
  const throwawayBalance = await devnet.getBalance(throwaway.publicKey);
  const payerPath = throwawayBalance > 1_000_000_000
    ? join(ROOT, "keys/payer.json")
    : join(process.env.HOME, ".config/solana/id.json");
  const payer = loadKeypairFile(payerPath);
  report.payerSource = payerPath.endsWith("id.json")
    ? "existing devnet CLI keypair (test SOL, not copied into the spike)"
    : "spike throwaway keypair";
  const playerA = loadKey("player-a.json");
  const playerB = loadKey("player-b.json");
  const observer = loadKey("observer.json");

  report.wallets = {
    payer: payer.publicKey.toBase58(),
    playerA: playerA.publicKey.toBase58(),
    playerB: playerB.publicKey.toBase58(),
    observer: observer.publicKey.toBase58(),
    programId: PROGRAM_ID.toBase58(),
  };

  const version = await fetch(TEE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getVersion" }),
  }).then((r) => r.json());
  report.teeVersion = version.result;
  console.log("TEE", JSON.stringify(version.result));

  try {
    await sdk.verifyTeeRpcIntegrity(TEE);
    report.steps.push({ label: "verifyTeeRpcIntegrity", ok: true, measurementPinned: false });
    console.log("ATTEST OK");
    const dcap = require("@phala/dcap-qvl");
    const challenge = Buffer.alloc(64, 7);
    const quoteRes = await fetch(`${TEE}/quote?challenge=${encodeURIComponent(challenge.toString("base64"))}`);
    const quoteBody = await quoteRes.json();
    const rawQuote = Uint8Array.from(Buffer.from(quoteBody.quote, "base64"));
    const collateral = await dcap.getCollateral("https://pccs.phala.network/tdx/certification/v4", rawQuote);
    dcap.verify(rawQuote, collateral, Math.floor(Date.now() / 1000));
    const parsed = dcap.Quote.parse(rawQuote);
    const td = parsed.report.asTd10() || parsed.report.asTd15()?.base;
    const hex = (bytes) => (bytes ? Buffer.from(bytes).toString("hex") : null);
    report.quote = {
      ok: true,
      mrtd: hex(td?.mrTd || td?.mrtd),
      rtmr0: hex(td?.rtMr0 || td?.rtmr0),
      rtmr1: hex(td?.rtMr1 || td?.rtmr1),
      rtmr2: hex(td?.rtMr2 || td?.rtmr2),
      rtmr3: hex(td?.rtMr3 || td?.rtmr3),
      reportKeys: td ? Object.keys(td) : [],
      note: "DCAP verification succeeded. The SDK does not compare these measurements to a published MagicBlock build.",
    };
    console.log("QUOTE KEYS", report.quote.reportKeys.join(","));
  } catch (error) {
    report.steps.push({ label: "verifyTeeRpcIntegrity", ok: false, ...errText(error) });
    console.log("ATTEST FAIL", String(error.message || error).slice(0, 400));
  }
  flush();

  const payerBalance = await devnet.getBalance(payer.publicKey);
  report.steps.push({ label: "payer balance before", lamports: payerBalance });
  console.log("PAYER", payer.publicKey.toBase58(), payerBalance);
  if (payerBalance < 1_500_000_000) {
    throw new Error(`Payer has ${payerBalance} lamports. Devnet faucet is closed and this is not enough to deploy.`);
  }
  const fundIx = [playerA, playerB, observer]
    .filter(async () => true)
    .map((player) => web3.SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: player.publicKey,
      lamports: 20_000_000,
    }));
  await trySend("fund player wallets", devnet, payer, fundIx, []);
  flush();

  const programInfo = await devnet.getAccountInfo(PROGRAM_ID);
  if (!programInfo) {
    console.log("DEPLOY");
    const out = execFileSync(
      "solana",
      [
        "program",
        "deploy",
        join(ROOT, "target/deploy/privacy_probe.so"),
        "--program-id",
        join(ROOT, "target/deploy/privacy_probe-keypair.json"),
        "--keypair",
        payerPath,
        "--url",
        "devnet",
        "--commitment",
        "confirmed",
      ],
      { encoding: "utf8" },
    );
    report.steps.push({ label: "deploy", ok: true, output: out.slice(0, 1500) });
    console.log(out);
  } else {
    report.steps.push({ label: "deploy", ok: true, skipped: true, owner: programInfo.owner.toBase58() });
    console.log("program already deployed");
  }
  flush();

  const payerTee = await authed(payer);
  const aTee = await authed(playerA);
  const bTee = await authed(playerB);
  const observerTee = await authed(observer);
  report.steps.push({
    label: "auth tokens",
    ok: true,
    expiresAt: {
      payer: payerTee.expiresAt,
      playerA: aTee.expiresAt,
      playerB: bTee.expiresAt,
      observer: observerTee.expiresAt,
    },
  });

  // Probe 1: public control, then private secret, then undelegate.
  const probe = probePda(1);
  report.probe = probe.toBase58();
  await trySend(
    "initialize probe 1",
    devnet,
    payer,
    [ix("initialize", [writable(probe), writable(payer.publicKey, true), readonly(SYSTEM_PROGRAM)], u64(1))],
    [],
  );
  await readAccount("l1 after init", devnet, probe, SECRET);

  const buffer = sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(probe, PROGRAM_ID);
  const record = sdk.delegationRecordPdaFromDelegatedAccount(probe);
  const metadata = sdk.delegationMetadataPdaFromDelegatedAccount(probe);
  await trySend(
    "delegate probe 1",
    devnet,
    payer,
    [
      ix(
        "delegate",
        [
          writable(payer.publicKey, true),
          writable(buffer),
          writable(record),
          writable(metadata),
          writable(probe),
          readonly(VALIDATOR),
          readonly(PROGRAM_ID),
          readonly(DELEGATION_PROGRAM),
          readonly(SYSTEM_PROGRAM),
        ],
        u64(1),
      ),
    ],
    [],
  );
  await readAccount("l1 after delegate", devnet, probe, SECRET);

  await trySend(
    "init public permission",
    payerTee.connection,
    payer,
    [permissionIx("init_permission", payer, probe, false, [])],
    [],
  );
  await trySend(
    "write public marker",
    aTee.connection,
    playerA,
    [writeIx(playerA, probe, PUBLIC_MARKER)],
    [],
  );
  await readAccount("observer bare tee public marker", bareTee, probe, PUBLIC_MARKER);
  await readAccount("observer authed tee public marker", observerTee.connection, probe, PUBLIC_MARKER);

  const readMember = member(payer.publicKey, FLAGS.TX_LOGS | FLAGS.TX_MESSAGE | FLAGS.TX_BALANCES | FLAGS.ACCOUNT_SIGNATURES);
  await trySend(
    "set private payer-read-only",
    payerTee.connection,
    payer,
    [permissionIx("set_access", payer, probe, true, [readMember])],
    [],
  );
  const secretWrite = await trySend(
    "write private secret as A",
    aTee.connection,
    playerA,
    [writeIx(playerA, probe, SECRET)],
    [],
  );
  await readAccount("l1 while private before commit", devnet, probe, SECRET);
  await readAccount("bare tee private secret", bareTee, probe, SECRET);
  await readAccount("observer tee private secret", observerTee.connection, probe, SECRET);
  await readAccount("player B tee private secret", bTee.connection, probe, SECRET);
  await readAccount("player A tee private secret", aTee.connection, probe, SECRET);
  await readAccount("payer tee private secret", payerTee.connection, probe, SECRET);

  if (secretWrite.signature) {
    await inspectTx("devnet write sig", devnet, secretWrite.signature, SECRET);
    await inspectTx("bare tee write sig", bareTee, secretWrite.signature, SECRET);
    await inspectTx("observer tee write sig", observerTee.connection, secretWrite.signature, SECRET);
    await inspectTx("player B tee write sig", bTee.connection, secretWrite.signature, SECRET);
    await inspectTx("player A tee write sig", aTee.connection, secretWrite.signature, SECRET);
    await inspectTx("payer tee write sig", payerTee.connection, secretWrite.signature, SECRET);
  }

  const wrong = Buffer.alloc(32, 1);
  const wrongCheck = await trySend(
    "A wrong check",
    aTee.connection,
    playerA,
    [checkIx(playerA, probe, wrong)],
    [],
  );
  const rightCheck = await trySend(
    "A right check",
    aTee.connection,
    playerA,
    [checkIx(playerA, probe, SECRET)],
    [],
  );
  if (wrongCheck.signature) {
    await inspectTx("observer wrong-check sig", observerTee.connection, wrongCheck.signature, wrong);
  }
  if (rightCheck.signature) {
    await inspectTx("observer right-check sig", observerTee.connection, rightCheck.signature, SECRET);
    await inspectTx("devnet right-check sig", devnet, rightCheck.signature, SECRET);
  }

  // Permission matrix on the same private account.
  const emptyAccess = await trySend(
    "set private empty members",
    payerTee.connection,
    payer,
    [permissionIx("set_access", payer, probe, true, [])],
    [],
  );
  if (emptyAccess.ok) {
    await trySend("empty-list write A", aTee.connection, playerA, [writeIx(playerA, probe, SECRET)], []);
    await trySend("empty-list write B", bTee.connection, playerB, [writeIx(playerB, probe, SECRET)], []);
    await trySend("empty-list write observer", observerTee.connection, observer, [writeIx(observer, probe, SECRET)], []);
    await readAccount("A read after empty list", aTee.connection, probe, SECRET);
    await readAccount("B read after empty list", bTee.connection, probe, SECRET);
  }

  const zeroFlag = await trySend(
    "set private A flags 0",
    payerTee.connection,
    payer,
    [permissionIx("set_access", payer, probe, true, [member(playerA.publicKey, 0)])],
    [],
  );
  if (zeroFlag.ok) {
    await trySend("flags0 write A", aTee.connection, playerA, [writeIx(playerA, probe, SECRET)], []);
    await trySend("flags0 write B", bTee.connection, playerB, [writeIx(playerB, probe, SECRET)], []);
    await readAccount("B read when only A is member flags0", bTee.connection, probe, SECRET);
    await readAccount("A read when flags0", aTee.connection, probe, SECRET);
  }

  const both = await trySend(
    "set private A message flags, B flags 0",
    payerTee.connection,
    payer,
    [
      permissionIx("set_access", payer, probe, true, [
        member(playerA.publicKey, FLAGS.TX_MESSAGE | FLAGS.TX_LOGS | FLAGS.ACCOUNT_SIGNATURES),
        member(playerB.publicKey, 0),
      ]),
    ],
    [],
  );
  let crossSig = null;
  if (both.ok) {
    const cross = await trySend(
      "A writes while B is member without message flags",
      aTee.connection,
      playerA,
      [writeIx(playerA, probe, SECRET)],
      [],
    );
    crossSig = cross.signature;
    await readAccount("A read with message flags", aTee.connection, probe, SECRET);
    await readAccount("B read without message flags", bTee.connection, probe, SECRET);
    await readAccount("observer read while A and B are members", observerTee.connection, probe, SECRET);
    if (crossSig) {
      await inspectTx("B getTransaction of A write", bTee.connection, crossSig, SECRET);
      await inspectTx("A getTransaction of A write", aTee.connection, crossSig, SECRET);
      await inspectTx("observer getTransaction of A write", observerTee.connection, crossSig, SECRET);
    }
  }
  flush();

  const undelegated = await trySend(
    "undelegate probe 1",
    payerTee.connection,
    payer,
    [
      ix("undelegate", [
        writable(payer.publicKey, true),
        writable(probe),
        readonly(MAGIC_PROGRAM),
        writable(MAGIC_CONTEXT),
      ], Buffer.alloc(0)),
    ],
    [],
  );

  const started = Date.now();
  let finalized = null;
  for (let i = 0; i < 40; i += 1) {
    const info = await devnet.getAccountInfo(probe, "confirmed");
    const owner = info ? info.owner.toBase58() : null;
    const row = {
      label: `l1 poll ${i}`,
      owner,
      containsSecret: info ? containsMarker(info.data, SECRET) : false,
      elapsedMs: Date.now() - started,
    };
    if (owner === PROGRAM_ID.toBase58()) {
      finalized = row;
      report.steps.push(row);
      console.log("FINAL", JSON.stringify(row));
      break;
    }
    if (i === 0 || i === 39) report.steps.push(row);
    console.log("WAIT", owner, row.containsSecret);
    await new Promise((r) => setTimeout(r, 6000));
  }
  report.finalized = finalized;
  await readAccount("l1 after wait", devnet, probe, SECRET);

  const sigs = await devnet.getSignaturesForAddress(probe, { limit: 20 }, "confirmed");
  report.l1Signatures = sigs.map((s) => s.signature);
  for (const sig of sigs) {
    await inspectTx(`l1 sig ${sig.signature.slice(0, 8)}`, devnet, sig.signature, SECRET);
  }
  if (undelegated.signature) {
    await inspectTx("tee undelegate sig payer", payerTee.connection, undelegated.signature, SECRET);
    await inspectTx("devnet undelegate sig", devnet, undelegated.signature, SECRET);
  }

  const commitState = sdk.commitStatePdaFromDelegatedAccount(probe);
  const commitRecord = sdk.commitRecordPdaFromDelegatedAccount(probe);
  await readAccount("commit state pda", devnet, commitState, SECRET);
  await readAccount("commit record pda", devnet, commitRecord, SECRET);
  await readAccount("delegation record", devnet, record, SECRET);
  await readAccount("delegation metadata", devnet, metadata, SECRET);

  try {
    const closed = execFileSync(
      "solana",
      ["program", "close", PROGRAM_ID.toBase58(), "--keypair", payerPath, "--url", "devnet", "--bypass-warning"],
      { encoding: "utf8" },
    );
    report.steps.push({ label: "close program to return devnet rent", ok: true, output: closed.slice(0, 800) });
    console.log(closed);
  } catch (error) {
    report.steps.push({
      label: "close program to return devnet rent",
      ok: false,
      message: String(error.stderr || error.message || error).slice(0, 800),
    });
  }
  report.payerBalanceAfter = await devnet.getBalance(payer.publicKey);
  report.finishedAt = new Date().toISOString();
  flush();
  console.log("WROTE", join(EVIDENCE, "run.json"));
}

main().catch((error) => {
  report.fatal = String(error?.stack || error);
  flush();
  console.error(error);
  process.exit(1);
});
