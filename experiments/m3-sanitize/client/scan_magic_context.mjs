/** Read-only. Scans the publicly readable Magic context on the TEE for the sealed test answers. */
import { readFileSync, writeFileSync } from "node:fs";

const TEE = "https://devnet-tee.magicblock.app";
const response = await fetch(TEE, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: ["MagicContext1111111111111111111111111111111", { encoding: "base64" }] }),
}).then((r) => r.json());
const data = Buffer.from(response.result.value.data[0], "base64");
const out = { at: new Date().toISOString(), reader: "no token", dataLength: data.length, nonZeroBytes: data.reduce((n, b) => n + (b ? 1 : 0), 0), sessions: {} };
for (const run of ["", "adversarial/", "surfaces/"]) {
  const state = JSON.parse(readFileSync(`evidence/${run}state.json`));
  out.sessions[run || "main"] = {
    containsAnswer: data.includes(Buffer.from(state.markers.answer, "hex")),
    containsWrongGuess: data.includes(Buffer.from(state.markers.wrong, "hex")),
  };
}
writeFileSync("evidence/magic_context_scan.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify(out));
