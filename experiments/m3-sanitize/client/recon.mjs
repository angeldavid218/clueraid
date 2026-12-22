/**
 * Read-only reconnaissance before the M3 program is written.
 * Sends no transactions. Records what the public TEE returns for the Magic
 * context and for a permission account that an earlier probe left private
 * with an empty member list.
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js");
const nacl = require("tweetnacl");
const sdk = require("@magicblock-labs/ephemeral-rollups-sdk");
const { Connection, Keypair, PublicKey } = web3;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EVIDENCE = join(ROOT, "evidence");
mkdirSync(EVIDENCE, { recursive: true });

const DEVNET = "https://api.devnet.solana.com";
const TEE = "https://devnet-tee.magicblock.app";
const PROBE_PROGRAM = new PublicKey("5vQn3bR23quDNR2SPnkA2wSFiSPmiBp4VGgSxAzJsCJC");
const NAMED = {
  magicContext: new PublicKey("MagicContext1111111111111111111111111111111"),
  magicProgram: new PublicKey("Magic11111111111111111111111111111111111111"),
  magicVault: new PublicKey("MagicVau1t999999999999999999999999999999999"),
  permissionProgram: new PublicKey("ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1"),
  magicAccountProgram: new PublicKey("EphSystem1111111111111111111111111111111111"),
};

function u64(value) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(BigInt(value));
  return buffer;
}

async function read(connection, pubkey, keepData) {
  try {
    const info = await connection.getAccountInfo(pubkey, "confirmed");
    if (!info) return { exists: false };
    return {
      exists: true,
      owner: info.owner.toBase58(),
      lamports: info.lamports,
      executable: info.executable,
      dataLength: info.data.length,
      dataHex: keepData && info.data.length <= 512 ? info.data.toString("hex") : undefined,
    };
  } catch (error) {
    return { error: String(error?.message || error).slice(0, 300) };
  }
}

async function main() {
  const payer = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf8"))),
  );
  const report = { at: new Date().toISOString(), tee: TEE, reader: payer.publicKey.toBase58() };

  report.teeVersion = (await fetch(TEE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getVersion" }),
  }).then((res) => res.json())).result;
  report.teeIdentity = (await fetch(TEE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getIdentity" }),
  }).then((res) => res.json()).catch((error) => ({ error: String(error) })));

  try {
    // Returns nothing on success and throws on failure.
    await sdk.verifyTeeRpcIntegrity(TEE);
    report.integrity = { ok: true, threw: false, measurementPinned: false };
  } catch (error) {
    report.integrity = { ok: false, message: String(error?.message || error).slice(0, 300) };
  }

  const { token } = await sdk.getAuthToken(
    TEE,
    payer.publicKey,
    async (message) => nacl.sign.detached(message, payer.secretKey),
  );
  const authed = new Connection(`${TEE}?token=${encodeURIComponent(token)}`, "confirmed");
  const bare = new Connection(TEE, "confirmed");
  const devnet = new Connection(DEVNET, "confirmed");

  report.named = {};
  for (const [name, pubkey] of Object.entries(NAMED)) {
    report.named[name] = {
      address: pubkey.toBase58(),
      teeBare: await read(bare, pubkey, false),
      teeAuthed: await read(authed, pubkey, false),
      devnet: await read(devnet, pubkey, false),
    };
  }

  report.probePermissions = {};
  for (const id of [1, 2, 6]) {
    const result = PublicKey.findProgramAddressSync([Buffer.from("result"), u64(id)], PROBE_PROGRAM)[0];
    const permission = sdk.permissionPdaFromAccount(result);
    report.probePermissions[id] = {
      result: result.toBase58(),
      permission: permission.toBase58(),
      resultDevnet: await read(devnet, result, false),
      resultTeeBare: await read(bare, result, false),
      resultTeeAuthed: await read(authed, result, false),
      permissionDevnet: await read(devnet, permission, true),
      permissionTeeBare: await read(bare, permission, true),
      permissionTeeAuthed: await read(authed, permission, true),
    };
  }

  writeFileSync(join(EVIDENCE, "recon.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
