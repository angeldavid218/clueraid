import { getSolanaConfig } from "@/lib/solana/config";
import type { ChallengeDetail } from "@/lib/types/challenge";
import {
  claimPrize,
  finalizeChallenge,
  refundPrize,
  sanitizeAndUndelegate,
} from "@/services/onchain-game";
import type { WalletActionContext } from "@/services/wallet-context";
import { explorerTxUrl } from "@/lib/solana/explorer";
import { normalizeSolanaError } from "@/lib/solana/errors";

export type SettlementAction =
  | "sanitize_undelegate"
  | "finalize"
  | "claim"
  | "refund";

export type SettlementActionView = {
  action: SettlementAction;
  visible: boolean;
  enabled: boolean;
  reason: string;
};

export type SettlementResult = {
  status: "blocked_unavailable" | "rejected" | "failed" | "confirmed";
  message: string;
  signature: string | null;
  explorerUrl: string | null;
};

export type SettlementPort = {
  getActionViews: (input: {
    challenge: ChallengeDetail;
    walletAddress: string | null;
    wrongNetwork: boolean;
  }) => SettlementActionView[];
  submit: (input: {
    action: SettlementAction;
    challenge: ChallengeDetail;
    wallet: WalletActionContext | null;
  }) => Promise<SettlementResult>;
};

function writeEnabled(action: SettlementAction): boolean {
  const config = getSolanaConfig();
  if (action === "claim") return config.writes.claim;
  if (action === "refund") return config.writes.refund;
  return config.writes.finalize;
}

export const settlementPort: SettlementPort = {
  getActionViews({ challenge, walletAddress, wrongNetwork }) {
    const isChain = challenge.source === "devnet";
    const expired =
      challenge.expiresAtUnix !== null &&
      Date.now() >= Number(challenge.expiresAtUnix) * 1000;

    return (
      [
        "sanitize_undelegate",
        "finalize",
        "claim",
        "refund",
      ] as const
    ).map((action) => {
      let reason = "Connect a Devnet wallet to evaluate this action.";
      let enabled = false;

      if (!isChain) {
        reason = "Demo fixtures are not on-chain vaults.";
      } else if (!writeEnabled(action)) {
        reason = "This action is disabled by configuration.";
      } else if (!walletAddress) {
        reason = "Connect a Devnet wallet to evaluate this action.";
      } else if (wrongNetwork) {
        reason = "Switch the wallet to Solana Devnet before settlement.";
      } else if (action === "claim") {
        if (challenge.chainStatus !== "settled") {
          reason = "Claim requires a Settled challenge.";
        } else if (challenge.winnerAddress !== walletAddress) {
          reason = "Claim is reserved for the public winner recorded onchain.";
        } else {
          enabled = true;
          reason = "Winner claim pays Challenge.winner once. Session is not loaded.";
        }
      } else if (action === "refund") {
        if (challenge.chainStatus !== "active") {
          reason = "Refund requires an Active challenge.";
        } else if (!expired) {
          reason = "Refund is unavailable until the deadline.";
        } else {
          enabled = true;
          reason =
            "Expiry refund pays the creator and does not wait for undelegation.";
        }
      } else if (action === "finalize") {
        if (challenge.chainStatus !== "active") {
          reason = "Finalize requires an Active challenge.";
        } else {
          enabled = true;
          reason =
            "Finalize copies the returned session winner. It moves no tokens.";
        }
      } else if (challenge.chainStatus !== "active") {
        reason = "Sanitize and undelegate apply while the challenge is Active.";
      } else {
        enabled = true;
        reason =
          "Any payer may sanitize, then undelegate, as separate TEE transactions.";
      }

      return { action, visible: true, enabled, reason };
    });
  },

  async submit({ action, challenge, wallet }) {
    if (!wallet) {
      return {
        status: "failed",
        message: "Connect a Devnet wallet before sending a transaction.",
        signature: null,
        explorerUrl: null,
      };
    }
    if (!challenge.challengeAccount || !challenge.sessionAddress) {
      return {
        status: "blocked_unavailable",
        message: "This challenge is missing public account addresses.",
        signature: null,
        explorerUrl: null,
      };
    }

    try {
      if (action === "sanitize_undelegate") {
        const result = await sanitizeAndUndelegate({
          wallet,
          challengeId: challenge.id,
          session: challenge.sessionAddress,
        });
        const signature = result.signatures.at(-1)?.signature ?? null;
        return {
          status: "confirmed",
          message: result.message,
          signature,
          explorerUrl: null,
        };
      }
      if (action === "finalize") {
        const result = await finalizeChallenge({
          wallet,
          challengeId: challenge.id,
          challengeAccount: challenge.challengeAccount,
          session: challenge.sessionAddress,
        });
        return {
          status: "confirmed",
          message:
            "Finalize confirmed. The vault balance was unchanged. Refresh to read the L1 winner.",
          signature: result.signature,
          explorerUrl: explorerTxUrl(result.signature),
        };
      }
      if (action === "claim") {
        const result = await claimPrize({
          wallet,
          challengeId: challenge.id,
          challengeAccount: challenge.challengeAccount,
        });
        return {
          status: "confirmed",
          message: "Claim confirmed. Refresh to read the updated vault and status.",
          signature: result.signature,
          explorerUrl: explorerTxUrl(result.signature),
        };
      }
      const result = await refundPrize({
        wallet,
        challengeId: challenge.id,
        challengeAccount: challenge.challengeAccount,
      });
      return {
        status: "confirmed",
        message: "Refund confirmed. Refresh to read the Refunded challenge.",
        signature: result.signature,
        explorerUrl: explorerTxUrl(result.signature),
      };
    } catch (error) {
      const normalized = normalizeSolanaError(error);
      return {
        status: normalized.code === "wallet_rejected" ? "rejected" : "failed",
        message: `${normalized.message} Public accounts will be refreshed.`,
        signature: null,
        explorerUrl: null,
      };
    }
  },
};
