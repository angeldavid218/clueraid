import { describe, expect, it } from "vitest";
import { decodeOptionBChallengeAccount } from "@/lib/solana/decode-challenge";
import { deriveChallengeAddresses } from "@/lib/solana/pda";
import { CLUERAID_PROGRAM_ID } from "@/lib/solana/program";

const RPC = "https://api.devnet.solana.com";

async function rpc(method: string, params: unknown[]) {
  const response = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return (await response.json()) as {
    result?: { value?: { owner: string; data: [string, string] } | null };
    error?: { message: string };
  };
}

describe("M11 live Devnet reads", () => {
  it("decodes the M10 happy-path challenge account", async () => {
    const payload = await rpc("getAccountInfo", [
      "H62JJgdMCqdzcrxA9gR8ccDDcEMyQi6Yh1uQE5gM4e6T",
      { encoding: "base64" },
    ]);
    expect(payload.error).toBeUndefined();
    const value = payload.result?.value;
    expect(value?.owner).toBe(CLUERAID_PROGRAM_ID);
    const binary = atob(value!.data[0]);
    const data = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      data[index] = binary.charCodeAt(index);
    }
    const decoded = decodeOptionBChallengeAccount(data);
    expect(decoded.challengeId).toBe(BigInt("17979101991112"));
    expect(decoded.status).toBe("claimed");
    expect(decoded.clueUri).toBe("m10-happy");
    const derived = await deriveChallengeAddresses(
      decoded.challengeId,
      decoded.mint,
    );
    expect(derived.challenge).toBe("H62JJgdMCqdzcrxA9gR8ccDDcEMyQi6Yh1uQE5gM4e6T");
    expect(derived.session).toBe(decoded.session);
    expect(derived.vault).toBe(decoded.vault);
  });
});
