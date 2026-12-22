import assert from "node:assert/strict";

function toChallengeDetail(record, presentation) {
  const finalizedWinnerLabel =
    presentation.presentationState === "settled" ||
    presentation.presentationState === "claimed"
      ? presentation.finalizedWinnerLabel
      : null;
  return { ...record, presentationState: presentation.presentationState, finalizedWinnerLabel };
}

function mapChainStatusToPresentation(status, expiresAtMs, nowMs) {
  if (status === "settled") return "settled";
  if (status === "claimed") return "claimed";
  if (status === "refunded") return "expired_refunded";
  return nowMs >= expiresAtMs ? "awaiting_settlement" : "active";
}

const hidden = toChallengeDetail(
  { id: "1" },
  { presentationState: "active", finalizedWinnerLabel: "winner" },
);
assert.equal(hidden.finalizedWinnerLabel, null);

const shown = toChallengeDetail(
  { id: "1" },
  { presentationState: "settled", finalizedWinnerLabel: "winner" },
);
assert.equal(shown.finalizedWinnerLabel, "winner");

assert.equal(mapChainStatusToPresentation("active", 10, 11), "awaiting_settlement");
assert.equal(mapChainStatusToPresentation("active", 10, 9), "active");
assert.equal(mapChainStatusToPresentation("refunded", 10, 11), "expired_refunded");

console.log("UI-4 read-model checks passed");
