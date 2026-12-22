/**
 * Post-upgrade settlement checks. Reuses the accounts created by run.mjs.
 */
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
const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");
const TOKEN_PROGRAM = spl.TOKEN_PROGRAM_ID;
const MINT = new PublicKey(prior.mint);
const report = { startedAt: new Date().toISOString(), steps: [] };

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
function marker(text) {
  if (Buffer.byteLength(text) !== 32) throw new Error(`${text} ${Buffer.byteLength(text)}`);
  return Buffer.from(text);
}
const FORGED = marker("FORGED-L1-ANSWER-PHASE06-18DEC!X");
function pda(seed, id) {
  return PublicKey.findProgramAddressSync([Buffer.from(seed), u64(id)], PROGRAM_ID)[0];
}
function writable(pubkey, signer = false) {
  return { pubkey, isSigner: signer, isWritable: true };
}
function readonly(pubkey, signer = false) {
  return { pubkey, isSigner: signer, isWritable: false };
}
function ix(name, keys, data = Buffer.alloc(0)) {
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data: Buffer.concat([IX[name], data]) });
}
function flush() {
  writeFileSync(join(ROOT, "evidence/finish.json"), JSON.stringify(report, null, 2));
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function send(connection, feePayer, instructions, signers = []) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }), ...instructions);
  const unique = [feePayer];
  for (const signer of signers) {
    if (!unique.some((entry) => entry.publicKey.equals(signer.publicKey))) unique.push(signer);
  }
  let last;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      return await sendAndConfirmTransaction(connection, tx, unique, { commitment: "confirmed" });
    } catch (error) {
      last = error;
      const text = String(error.message || error);
      if (!text.includes("429") && !text.includes("fetch failed")) throw error;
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
    const row = { label, ok: false, message: String(error.message || error).slice(0, 900), logs: error.logs || [] };
    report.steps.push(row);
    console.log("FAIL", label, row.message.slice(0, 240));
    flush();
    return row;
  }
}
function loadKey(name) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(ROOT, "keys", name), "utf8"))));
}
function delegateIx(creator, result, id) {
  return ix("delegate", [
    writable(creator.publicKey, true),
    writable(sdk.delegateBufferPdaFromDelegatedAccountAndOwnerProgram(result, PROGRAM_ID)),
    writable(sdk.delegationRecordPdaFromDelegatedAccount(result)),
    writable(sdk.delegationMetadataPdaFromDelegatedAccount(result)),
    writable(result),
    readonly(VALIDATOR),
    readonly(PROGRAM_ID),
    readonly(DELEGATION),
    readonly(SystemProgram.programId),
  ], u64(id));
}
function claimIx(name, signer, id, destination, vault) {
  return ix(name, [
    readonly(signer.publicKey, true),
    writable(pda("result", id)),
    writable(pda("vault-config", id)),
    writable(vault),
    readonly(pda("vault", id)),
    writable(destination),
    readonly(MINT),
    readonly(new PublicKey(prior.wallets.payer)),
    readonly(TOKEN_PROGRAM),
  ], u64(id));
}
async function scanSig(signature, markers) {
  const body = JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "getTransaction",
    params: [signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }],
  });
  const response = await fetch(DEVNET_URL, { method: "POST", headers: { "content-type": "application/json" }, body }).then((r) => r.json());
  const tx = response.result;
  if (!tx) return { found: false };
  const hits = [];
  for (const [index, entry] of tx.transaction.message.instructions.entries()) {
    let raw = Buffer.alloc(0);
    try { raw = Buffer.from(decode58(entry.data)); } catch { /* ignore */ }
    for (const [name, markerValue] of Object.entries(markers)) {
      if (raw.includes(markerValue)) hits.push(`ix${index}:${name}`);
    }
  }
  const logs = tx.meta?.logMessages || [];
  for (const [name, markerValue] of Object.entries(markers)) {
    if (logs.join("\n").includes(markerValue.toString())) hits.push(`log:${name}`);
  }
  return { found: true, err: tx.meta?.err ?? null, hits, logs: logs.slice(0, 25), version: tx.version };
}

async function main() {
  const devnet = new Connection(DEVNET_URL, "confirmed");
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf8"))));
  const playerB = loadKey("player-b.json");
  const attacker = loadKey("attacker.json");
  const winnerAta = new PublicKey(prior.winnerAta);
  const attackerAta = new PublicKey(prior.attackerAta);
  const creatorAta = new PublicKey(prior.creatorAta);
  const vault1 = new PublicKey(prior.vaults["1"]);
  const { token } = await sdk.getAuthToken(TEE, payer.publicKey, async (message) => nacl.sign.detached(message, payer.secretKey));
  const tee = new Connection(`${TEE}?token=${encodeURIComponent(token)}`, "confirmed");

  const result1 = pda("result", 1);
  const retry = await trySend("retry undelegate chal1", tee, payer, [ix("undelegate", [
    writable(payer.publicKey, true), writable(result1), readonly(MAGIC_PROGRAM), writable(MAGIC_CONTEXT),
  ])]);
  let info = null;
  for (let i = 0; i < 20; i += 1) {
    info = await devnet.getAccountInfo(result1);
    if (info && info.owner.equals(PROGRAM_ID)) break;
    await sleep(1000);
  }
  const answer1 = Buffer.from(prior.markers.answer1);
  const wrong1 = Buffer.from(prior.markers.wrong1);
  report.chal1Account = {
    owner: info?.owner?.toBase58() || null,
    len: info?.data?.length || 0,
    status: info?.data?.[56] ?? null,
    origin: info?.data?.[185] ?? null,
    winner: info && info.data.length >= 89 ? new PublicKey(info.data.subarray(57, 89)).toBase58() : null,
    answer: info ? info.data.includes(answer1) : null,
    wrong: info ? info.data.includes(wrong1) : null,
  };
  console.log("ACCOUNT", report.chal1Account);
  const sigs = await devnet.getSignaturesForAddress(result1, { limit: 4 });
  report.chal1Sigs = [];
  for (const row of sigs) {
    const scanned = await scanSig(row.signature, { answer1, wrong1 });
    report.chal1Sigs.push({ signature: row.signature, ...scanned });
    console.log("SIG", row.signature.slice(0, 8), scanned.err, scanned.hits);
  }

  const forgedWinner = await trySend("forged winner", devnet, payer, [claimIx("claim", attacker, 1, attackerAta, vault1)], [attacker]);
  const substituted = await trySend("substitute result", devnet, payer, [ix("claim", [
    readonly(playerB.publicKey, true), writable(pda("result", 2)), writable(pda("vault-config", 1)),
    writable(vault1), readonly(pda("vault", 1)), writable(winnerAta), readonly(MINT),
    readonly(payer.publicKey), readonly(TOKEN_PROGRAM),
  ], u64(1))], [playerB]);
  const unauthorized = await trySend("unauthorized account", devnet, payer, [ix("claim", [
    readonly(playerB.publicKey, true), writable(MINT), writable(pda("vault-config", 1)),
    writable(vault1), readonly(pda("vault", 1)), writable(winnerAta), readonly(MINT),
    readonly(payer.publicKey), readonly(TOKEN_PROGRAM),
  ], u64(1))], [playerB]);
  const reuse = await trySend("reuse against chal4 vault", devnet, payer, [ix("claim", [
    readonly(playerB.publicKey, true), writable(result1), writable(pda("vault-config", 4)),
    writable(new PublicKey(prior.vaults["4"])), readonly(pda("vault", 4)), writable(winnerAta), readonly(MINT),
    readonly(payer.publicKey), readonly(TOKEN_PROGRAM),
  ], u64(4))], [playerB]);
  const both = await trySend("claim and refund same tx", devnet, payer, [
    claimIx("claim", playerB, 1, winnerAta, vault1),
    claimIx("refund", payer, 1, creatorAta, vault1),
  ], [playerB]);
  const refundSettled = await trySend("refund settled", devnet, payer, [claimIx("refund", payer, 1, creatorAta, vault1)]);
  const claim = await trySend("valid claim", devnet, payer, [claimIx("claim", playerB, 1, winnerAta, vault1)], [playerB]);
  const claimTwice = await trySend("claim twice", devnet, payer, [claimIx("claim", playerB, 1, winnerAta, vault1)], [playerB]);
  const refundAfter = await trySend("refund after claim", devnet, payer, [claimIx("refund", payer, 1, creatorAta, vault1)]);
  report.adversarial = { retry, forgedWinner, substituted, unauthorized, reuse, both, refundSettled, claim, claimTwice, refundAfter };
  report.balances = {
    vault1: (await devnet.getTokenAccountBalance(vault1)).value.amount,
    winner: (await devnet.getTokenAccountBalance(winnerAta)).value.amount,
    attacker: (await devnet.getTokenAccountBalance(attackerAta)).value.amount,
  };

  const id = 5;
  const authority = pda("vault", id);
  const vault = await spl.getOrCreateAssociatedTokenAccount(devnet, payer, MINT, authority, true);
  await spl.mintTo(devnet, payer, MINT, vault.address, payer, 1000);
  const result5 = pda("result", id);
  await trySend("init forge challenge", devnet, payer, [ix("initialize", [
    writable(result5), writable(pda("vault-config", id)), readonly(vault.address), readonly(authority),
    writable(payer.publicKey, true), readonly(TOKEN_PROGRAM), readonly(SystemProgram.programId),
  ], Buffer.concat([u64(id), i64(1), u64(1000)]))]);
  await trySend("forge seal", devnet, payer, [ix("seal_answer", [readonly(payer.publicKey, true), writable(result5)], FORGED)]);
  await trySend("forge guess", devnet, payer, [ix("submit_guess", [readonly(attacker.publicKey, true), writable(result5)], FORGED)], [attacker]);
  await trySend("forge sanitize", devnet, payer, [ix("sanitize", [readonly(payer.publicKey, true), writable(result5)])]);
  const forgeClaim = await trySend("forge claim without tee", devnet, payer, [claimIx("claim", attacker, id, attackerAta, vault.address)], [attacker]);
  report.forge = {
    forgeClaim,
    attacker: (await devnet.getTokenAccountBalance(attackerAta)).value.amount,
    vault: (await devnet.getTokenAccountBalance(vault.address)).value.amount,
  };

  const id6 = 6;
  const authority6 = pda("vault", id6);
  const vault6 = await spl.getOrCreateAssociatedTokenAccount(devnet, payer, MINT, authority6, true);
  await spl.mintTo(devnet, payer, MINT, vault6.address, payer, 1000);
  const result6 = pda("result", id6);
  await trySend("init and delegate same tx", devnet, payer, [
    ix("initialize", [
      writable(result6), writable(pda("vault-config", id6)), readonly(vault6.address), readonly(authority6),
      writable(payer.publicKey, true), readonly(TOKEN_PROGRAM), readonly(SystemProgram.programId),
    ], Buffer.concat([u64(id6), i64(1), u64(1000)])),
    delegateIx(payer, result6, id6),
  ]);
  const sealAfter = await trySend("seal on L1 after atomic delegate", devnet, payer, [
    ix("seal_answer", [readonly(payer.publicKey, true), writable(result6)], FORGED),
  ]);
  report.atomicDelegate = { sealAfter, owner: (await devnet.getAccountInfo(result6))?.owner?.toBase58() || null };
  report.vaultOwner = (await devnet.getAccountInfo(vault1)).owner.toBase58();
  flush();
  console.log("BAL", report.balances, "FORGE", report.forge, "ATOMIC", report.atomicDelegate);
}

main().catch((error) => {
  report.fatal = String(error.stack || error).slice(0, 1500);
  flush();
  console.error(report.fatal);
  process.exit(1);
});
