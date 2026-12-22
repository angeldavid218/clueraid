import {
  CLUERAID_LAYOUT,
  CLUERAID_PROGRAM_ID,
  MAGICBLOCK_TEE_RPC,
  M10_TEST_MINT,
  isExperimentalProgramId,
} from "@/lib/solana/program";

export const DEVNET_GENESIS_HASH =
  "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

export const DEFAULT_DEVNET_RPC_URL = "https://api.devnet.solana.com";

export type SolanaClusterName = "devnet";

export type ClueRaidSolanaConfig = {
  cluster: SolanaClusterName;
  chain: "solana:devnet";
  rpcUrl: string;
  teeRpcUrl: string;
  programId: string | null;
  prizeMint: string;
  verifiedLayout: "option-b-challenge-v1" | null;
  readsEnabled: boolean;
  writes: {
    create: boolean;
    guess: boolean;
    finalize: boolean;
    claim: boolean;
    refund: boolean;
  };
};

function trimEnv(value: string | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function writeFlagEnabled(
  value: string | undefined,
  defaultEnabled: boolean,
): boolean {
  const trimmed = trimEnv(value);
  if (trimmed === "true") {
    return true;
  }
  if (trimmed === "false") {
    return false;
  }
  return defaultEnabled;
}

export function getSolanaConfig(): ClueRaidSolanaConfig {
  // Next.js only inlines NEXT_PUBLIC_ values for static property access.
  const clusterEnv = trimEnv(process.env.NEXT_PUBLIC_SOLANA_CLUSTER) ?? "devnet";
  if (clusterEnv !== "devnet") {
    throw new Error(
      "ClueRaid is configured for Solana Devnet only. Set NEXT_PUBLIC_SOLANA_CLUSTER=devnet.",
    );
  }

  const layout =
    trimEnv(process.env.NEXT_PUBLIC_CLUERAID_VERIFIED_LAYOUT) ?? CLUERAID_LAYOUT;
  const verifiedLayout =
    layout === CLUERAID_LAYOUT ? "option-b-challenge-v1" : null;
  const configuredProgramId =
    trimEnv(process.env.NEXT_PUBLIC_CLUERAID_PROGRAM_ID) ?? CLUERAID_PROGRAM_ID;
  const programId =
    configuredProgramId === CLUERAID_PROGRAM_ID &&
    !isExperimentalProgramId(configuredProgramId)
      ? configuredProgramId
      : null;

  const readsEnabled = Boolean(programId && verifiedLayout);

  return {
    cluster: "devnet",
    chain: "solana:devnet",
    rpcUrl:
      trimEnv(process.env.NEXT_PUBLIC_SOLANA_RPC_URL) ?? DEFAULT_DEVNET_RPC_URL,
    teeRpcUrl:
      trimEnv(process.env.NEXT_PUBLIC_MAGICBLOCK_TEE_RPC) ?? MAGICBLOCK_TEE_RPC,
    programId,
    prizeMint:
      trimEnv(process.env.NEXT_PUBLIC_CLUERAID_PRIZE_MINT) ?? M10_TEST_MINT,
    verifiedLayout,
    readsEnabled,
    writes: {
      create: readsEnabled &&
        writeFlagEnabled(
          process.env.NEXT_PUBLIC_CLUERAID_ENABLE_CREATE,
          readsEnabled,
        ),
      guess: readsEnabled &&
        writeFlagEnabled(
          process.env.NEXT_PUBLIC_CLUERAID_ENABLE_GUESS,
          readsEnabled,
        ),
      finalize: readsEnabled &&
        writeFlagEnabled(
          process.env.NEXT_PUBLIC_CLUERAID_ENABLE_FINALIZE,
          readsEnabled,
        ),
      claim: readsEnabled &&
        writeFlagEnabled(
          process.env.NEXT_PUBLIC_CLUERAID_ENABLE_CLAIM,
          readsEnabled,
        ),
      refund: readsEnabled &&
        writeFlagEnabled(
          process.env.NEXT_PUBLIC_CLUERAID_ENABLE_REFUND,
          readsEnabled,
        ),
    },
  };
}

export function shortenAddress(value: string, size = 4): string {
  if (value.length <= size * 2 + 1) {
    return value;
  }
  return `${value.slice(0, size)}…${value.slice(-size)}`;
}

export { CLUERAID_PROGRAM_ID };
