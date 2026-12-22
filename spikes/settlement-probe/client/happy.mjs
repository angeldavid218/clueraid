/** Fixed-callback happy path for challenge 7, then the L1 claim attacks. */
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js");
const nacl = require("tweetnacl");
const sdk = require("@magicblock-labs/ephemeral-rollups-sdk");
const spl = require("@solana/spl-token");
const bs58 = require("bs58");
const decode58 = bs58.decode || bs58.default.decode;
const {
  Connection, Keypair, PublicKey, SystemProgram, Transaction,
  TransactionInstruction, ComputeBudgetProgram, sendAndConfirmTransaction,
} = web3;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const prior = JSON.parse(readFileSync(join(ROOT, "evidence/run.json"), "utf8"));
const idl = JSON.parse(readFileSync(join(ROOT, "target/idl/settlement_probe.json"), "utf8"));
const PROGRAM_ID = new PublicKey(idl.address);
const IX = Object.fromEntries(idl.instructions.map((entry) => [entry.name, Buffer.from(entry.discriminator)]));
const DEVNET_URL = "https://api.devnet.solana.com";
const TEE = "https://devnet-tee.magicblock.app";
const VALIDATOR = new PublicKey("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
const DELEGATION = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const PERMISSION = new PublicKey("ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1");
const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");
const MAGIC_VAULT = new PublicKey("MagicVau1t999999999999999999999999999999999");
const TOKEN = spl.TOKEN_PROGRAM_ID;
const MINT = new PublicKey(prior.mint);
const ID = 7;
const ANSWER = Buffer.from("ANSWER7-FIXED-PATH-18DEC2026!!!!");
const WRONG = Buffer.from("WRONG7-PLAYER-A-PATH-18DEC2026!!");
const report = { startedAt: new Date().toISOString(), steps: [] };

function u64(n) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }
function i64(n) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; }
function pda(seed, id = ID) { return PublicKey.findProgramAddressSync([Buffer.from(seed), u64(id)], PROGRAM_ID)[0]; }
const w = (pubkey, signer = false) => ({ pubkey, isSigner: signer, isWritable: true });
const r = (pubkey, signer = false) => ({ pubkey, isSigner: signer, isWritable: false });
function ix(name, keys, data = Buffer.alloc(0)) {
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data: Buffer.concat([IX[name], data]) });
}
function flush() { writeFileSync(join(ROOT, "evidence/happy.json"), JSON.stringify(report, null, 2)); }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function load(name) { return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(ROOT, "keys", name), "utf8")))); }

async function send(connection, feePayer, instructions, signers = []) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }), ...instructions);
  const unique = [feePayer];
  for (const signer of signers) if (!unique.some((entry) => entry.publicKey.equals(signer.publicKey))) unique.push(signer);
  let last;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try { return await sendAndConfirmTransaction(connection, tx, unique, { commitment: "confirmed" }); }
    catch (error) {
      last = error;
      if (!String(error.message || error).includes("429") && !String(error.message || error).includes("fetch failed")) throw error;
      await sleep(800 * attempt);
    }
  }
  throw last;
}
async function trySend(label, connection, feePayer, instructions, signers) {
  try {
    const signature = await send(connection, feePayer, instructions, signers);
    report.steps.push({ label, ok: true, signature });
    console.log("OK", label, signature);
    flush();
    return { ok: true, signature };
  } catch (error) {
    const row = { label, ok: false, message: String(error.message || error).slice(0, 700) };
    report.steps.push(row);
    console.log("FAIL", label, row.message.slice(0, 220));
    flush();
    return row;
  }
}
async function scan(signature) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }] });
  const tx = (await fetch(DEVNET_URL, { method: "POST", headers: { "content-type": "application/json" }, body }).then((res) => res.json())).result;
  if (!tx) return { found: false };
  const hits = [];
  for (const [index, entry] of tx.transaction.message.instructions.entries()) {
    let raw = Buffer.alloc(0);
    try { raw = Buffer.from(decode58(entry.data)); } catch { /* ignore */ }
    if (raw.includes(ANSWER)) hits.push(`ix${index}:answer`);
    if (raw.includes(WRONG)) hits.push(`ix${index}:wrong`);
  }
  const logs = (tx.meta?.logMessages || []).join("\n");
  if (logs.includes(ANSWER.toString())) hits.push("log:answer");
  if (logs.includes(WRONG.toString())) hits.push("log:wrong");
  writeFileSync(join(ROOT, `evidence/l1_happy_${signature.slice(0, 8)}.json`), JSON.stringify(tx));
  return { found: true, err: tx.meta?.err ?? null, hits, version: tx.version, logs: (tx.meta?.logMessages || []).slice(0, 20) };
}

async function main() {
  const devnet = new Connection(DEVNET_URL, "confirmed");
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf8"))));
  const playerA = load("player-a.json");
  const playerB = load("player-b.json");
  const attacker = load("attacker.json");
  const winnerAta = new PublicKey(prior.winnerAta);
  const attackerAta = new PublicKey(prior.attackerAta);
  const creatorAta = new PublicKey(prior.creatorAta);
  const authority = pda("vault");
  const vault = (await spl.getOrCreateAssociatedTokenAccount(devnet, payer, MINT, authority, true)).address;
  await spl.mintTo(devnet, payer, MINT, vault, payer, 1000);
  const result = pda("result");
  const { token } = await sdk.getAuthToken(TEE, payer.publicKey, async (message) => nacl.sign.detached(message, payer.secretKey));
  const tee = new Connection(`${TEE}?token=${encodeURIComponent(token)}`, "confirmed");
  const permission = sdk.permissionPdaFromAccount(result);

  await trySend("init 7", devnet, payer, [ix("initialize", [
    w(result), w(pda("vault-config")), r(vault), r(authority), w(payer.publicKey, true), r(TOKEN), r(SystemProgram.programId),
  ], Buffer.concat([u64(ID), i64(1), u64(1000)]))]);
  await trySend("delegate 7", devnet, payer, [ix("delegate", [
    w(payer.publicKey, true),
    w(sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(result, PROGRAM_ID)),
    w(sdk.delegationRecordPdaFromDelegatedAccount(result)),
    w(sdk.delegationMetadataPdaFromDelegatedAccount(result)),
    w(result), r(VALIDATOR), r(PROGRAM_ID), r(DELEGATION), r(SystemProgram.programId),
  ], u64(ID))]);
  await trySend("permission 7", tee, payer, [ix("init_permission", [
    w(payer.publicKey, true), w(result), w(permission), r(PERMISSION), w(MAGIC_VAULT), r(MAGIC_PROGRAM),
  ], Buffer.from([1]))]);
  await trySend("seal 7", tee, payer, [ix("seal_answer", [r(payer.publicKey, true), w(result)], ANSWER)]);
  const wrong = await trySend("wrong 7", tee, payer, [ix("submit_guess", [r(playerA.publicKey, true), w(result)], WRONG)], [playerA]);
  const right = await trySend("right 7", tee, payer, [ix("submit_guess", [r(playerB.publicKey, true), w(result)], ANSWER)], [playerB]);
  await trySend("sanitize 7", tee, payer, [ix("sanitize", [r(payer.publicKey, true), w(result)])]);
  const undelegate = await trySend("undelegate 7", tee, payer, [ix("undelegate", [
    w(payer.publicKey, true), w(result), r(MAGIC_PROGRAM), w(MAGIC_CONTEXT),
  ])]);
  let info = null;
  for (let i = 0; i < 25; i += 1) {
    info = await devnet.getAccountInfo(result);
    if (info?.owner.equals(PROGRAM_ID)) break;
    await sleep(1000);
  }
  report.account = {
    owner: info?.owner.toBase58() || null,
    status: info?.data?.[56] ?? null,
    winner: info && info.data.length >= 89 ? new PublicKey(info.data.subarray(57, 89)).toBase58() : null,
    answer: Boolean(info?.data.includes(ANSWER)),
    wrong: Boolean(info?.data.includes(WRONG)),
  };
  console.log("ACCOUNT", report.account);
  const sigs = await devnet.getSignaturesForAddress(result, { limit: 6 });
  report.sigs = [];
  for (const row of sigs) {
    if (row.signature === wrong.signature || row.signature === right.signature || row.signature === undelegate.signature) {
      report.sigs.push({ signature: row.signature, onL1: true, note: "tee signature also listed" });
    }
    const scanned = await scan(row.signature);
    report.sigs.push({ signature: row.signature, l1err: row.err, ...scanned });
    console.log("SIG", row.signature.slice(0, 8), JSON.stringify(row.err), scanned.hits);
  }
  const devnetWrong = await devnet.getTransaction(wrong.signature || "", { commitment: "confirmed", maxSupportedTransactionVersion: 1 }).catch(() => null);
  report.guessOnDevnet = { wrong: Boolean(devnetWrong), right: Boolean(await devnet.getTransaction(right.signature || "", { commitment: "confirmed", maxSupportedTransactionVersion: 1 }).catch(() => null)) };

  const claimTo = (name, signer, destination) => ix(name, [
    r(signer.publicKey, true), w(result), w(pda("vault-config")), w(vault), r(authority),
    w(destination), r(MINT), r(payer.publicKey), r(TOKEN),
  ], u64(ID));
  report.attacks = {
    forged: await trySend("forged winner", devnet, payer, [claimTo("claim", attacker, attackerAta)], [attacker]),
    earlyRefund: await trySend("refund settled", devnet, payer, [claimTo("refund", payer, creatorAta)]),
    both: await trySend("claim and refund same tx", devnet, payer, [claimTo("claim", playerB, winnerAta), claimTo("refund", payer, creatorAta)], [playerB]),
    claim: await trySend("valid claim", devnet, payer, [claimTo("claim", playerB, winnerAta)], [playerB]),
    twice: await trySend("claim twice", devnet, payer, [claimTo("claim", playerB, winnerAta)], [playerB]),
    refundAfter: await trySend("refund after claim", devnet, payer, [claimTo("refund", payer, creatorAta)]),
  };
  report.balances = {
    vault: (await devnet.getTokenAccountBalance(vault)).value.amount,
    winner: (await devnet.getTokenAccountBalance(winnerAta)).value.amount,
  };
  report.vaultOwner = (await devnet.getAccountInfo(vault)).owner.toBase58();
  flush();
  console.log(JSON.stringify({ account: report.account, attacks: Object.fromEntries(Object.entries(report.attacks).map(([k, v]) => [k, v.ok])), balances: report.balances }, null, 2));
}

main().catch((error) => {
  report.fatal = String(error.stack || error).slice(0, 1200);
  flush();
  console.error(report.fatal);
  process.exit(1);
});
