import { address, createSolanaRpc, isAddress } from "@solana/kit";
import { DEVNET_GENESIS_HASH, getSolanaConfig } from "@/lib/solana/config";
import { normalizeSolanaError } from "@/lib/solana/errors";

export type ClusterProbe = {
  ok: boolean;
  rpcUrl: string;
  genesisHash: string | null;
  expectedGenesisHash: string;
  cluster: "devnet";
  error: string | null;
};

export type ProgramProbe = {
  programId: string | null;
  exists: boolean;
  executable: boolean;
  owner: string | null;
  accountCount: number | null;
  layoutVerified: boolean;
  error: string | null;
};

function getServerRpc() {
  const { rpcUrl } = getSolanaConfig();
  return createSolanaRpc(rpcUrl);
}

export async function probeDevnetCluster(): Promise<ClusterProbe> {
  const { rpcUrl } = getSolanaConfig();
  try {
    const rpc = getServerRpc();
    const genesisHash = await rpc.getGenesisHash().send();
    const ok = genesisHash === DEVNET_GENESIS_HASH;
    return {
      ok,
      rpcUrl,
      genesisHash,
      expectedGenesisHash: DEVNET_GENESIS_HASH,
      cluster: "devnet",
      error: ok
        ? null
        : "The configured RPC genesis hash does not match Solana Devnet.",
    };
  } catch (error) {
    return {
      ok: false,
      rpcUrl,
      genesisHash: null,
      expectedGenesisHash: DEVNET_GENESIS_HASH,
      cluster: "devnet",
      error: normalizeSolanaError(error).message,
    };
  }
}

export async function probeConfiguredProgram(): Promise<ProgramProbe> {
  const config = getSolanaConfig();
  if (!config.programId) {
    return {
      programId: null,
      exists: false,
      executable: false,
      owner: null,
      accountCount: null,
      layoutVerified: false,
      error: "No verified ClueRaid program ID is configured.",
    };
  }

  if (!isAddress(config.programId)) {
    return {
      programId: config.programId,
      exists: false,
      executable: false,
      owner: null,
      accountCount: null,
      layoutVerified: false,
      error: "NEXT_PUBLIC_CLUERAID_PROGRAM_ID is not a valid Solana address.",
    };
  }

  try {
    const rpc = getServerRpc();
    const programAddress = address(config.programId);
    const account = await rpc
      .getAccountInfo(programAddress, { encoding: "base64" })
      .send();

    if (!account.value) {
      return {
        programId: config.programId,
        exists: false,
        executable: false,
        owner: null,
        accountCount: 0,
        layoutVerified: false,
        error: "The configured program account was not found on this cluster.",
      };
    }

    let accountCount: number | null = null;
    try {
      const programAccounts = await rpc
        .getProgramAccounts(programAddress, {
          encoding: "base64",
          dataSlice: { offset: 0, length: 0 },
        })
        .send();
      accountCount = programAccounts.length;
    } catch (error) {
      accountCount = null;
      return {
        programId: config.programId,
        exists: true,
        executable: account.value.executable,
        owner: account.value.owner,
        accountCount,
        layoutVerified: config.verifiedLayout === "option-b-challenge-v1",
        error: normalizeSolanaError(error).message,
      };
    }

    return {
      programId: config.programId,
      exists: true,
      executable: account.value.executable,
      owner: account.value.owner,
      accountCount,
      layoutVerified: config.verifiedLayout === "option-b-challenge-v1",
      error: config.readsEnabled
        ? null
        : "A program ID is configured, but the public Challenge layout has not been marked verified.",
    };
  } catch (error) {
    return {
      programId: config.programId,
      exists: false,
      executable: false,
      owner: null,
      accountCount: null,
      layoutVerified: false,
      error: normalizeSolanaError(error).message,
    };
  }
}
