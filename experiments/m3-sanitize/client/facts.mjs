import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const require = createRequire(process.cwd() + "/client/");
const bs58m = require("bs58"); const bs58 = bs58m.default ?? bs58m;
const sdk = require("@magicblock-labs/ephemeral-rollups-sdk");
const { PublicKey } = require("@solana/web3.js");
const walk = (d) => readdirSync(d).flatMap((n) => statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]);
const files = walk("evidence");
const states = files.filter((f) => f.endsWith("state.json")).map((f) => JSON.parse(readFileSync(f)));
const hits = [];
for (const f of files) {
  const t = readFileSync(f, "utf8");
  if (/token=(?!REDACTED)[A-Za-z0-9._%-]{12,}/.test(t)) hits.push(["TOKEN", f]);
  for (const s of states) {
    const m = Buffer.from(s.markers.answer, "hex");
    for (const [enc, v] of [["hex", s.markers.answer], ["b58", bs58.encode(m)], ["b64", m.toString("base64")]]) if (t.includes(v) && !f.endsWith("state.json")) hits.push(["ANSWER " + enc, f]);
  }
}
console.log("evidence files:", files.length, "hits:", JSON.stringify(hits));
console.log("feesVault", sdk.feesVaultPda().toBase58(), "teeValidatorFeesVault", sdk.validatorFeesVaultPdaFromValidator(new PublicKey("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo")).toBase58());
const r = JSON.parse(readFileSync("evidence/run.json"));
console.log("versions", JSON.stringify(r.versions));
console.log("wallets", JSON.stringify(r.wallets));
console.log("addresses", JSON.stringify(r.addresses), "challengeId", r.challengeId);
console.log("markers", JSON.stringify(r.markers));
console.log("tee", JSON.stringify(r.tee));
console.log("fatal", JSON.stringify(r.fatal || null));
for (const s of r.steps) console.log([s.layer, s.label, s.ok ? "ok" : "rej", s.signature, (s.message||"").match(/custom program error: (0x[0-9a-f]+)/)?.[1] || (s.errorNumber ? s.errorNumber.match(/Error Number: (\d+)/)?.[1] : "") , s.slot || ""].join(" | "));
for (const run of ["adversarial", "surfaces"]) {
  const x = JSON.parse(readFileSync(`evidence/${run}/run.json`));
  console.log("=== " + run, "challengeId", x.challengeId, JSON.stringify(x.addresses && { challenge: x.addresses.challenge, session: x.addresses.session, vault: x.addresses.vault, mint: x.addresses.mint }), "fatal", JSON.stringify(x.fatal || null));
  for (const s of x.steps) console.log([s.layer, s.label, s.ok ? "ok" : "rej", s.signature].join(" | "));
  if (run === "surfaces") for (const [g, rs] of Object.entries(x.subscriptions)) for (const [n, row] of Object.entries(rs)) console.log(g, n, "opened=" + row.opened, "errors=" + row.errors.length, JSON.stringify(Object.keys(row.notifications)));
  if (run === "surfaces") console.log(JSON.stringify(x.tests.other_rpc_surfaces), JSON.stringify(x.anonymousOracle), x.tee.integrity && JSON.stringify(x.tee.integrity));
  if (run === "adversarial") console.log(JSON.stringify(x.tests.state_after_attack), x.tests.oracle_guess_with_sanitize.indexReportedByOracle, JSON.stringify(x.tests.foreign_program_commit.commit), x.tests.foreign_program_read.control.matches, JSON.stringify(x.tests.foreign_program_read.realSend), JSON.stringify(x.tests.foreign_program_read.creatorField));
}
