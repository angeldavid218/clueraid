export function parseUiAmountToRaw(amount: string, decimals: number): bigint {
  const trimmed = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error("Enter a prize amount using digits and an optional decimal.");
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new Error("Mint decimals are invalid.");
  }
  const [whole, fraction = ""] = trimmed.split(".");
  if (fraction.length > decimals) {
    throw new Error(
      `This mint supports at most ${decimals} decimal place${decimals === 1 ? "" : "s"}.`,
    );
  }
  const padded = fraction.padEnd(decimals, "0");
  const raw = BigInt(`${whole}${padded}`.replace(/^0+(?=\d)/, "") || "0");
  if (raw <= BigInt(0)) {
    throw new Error("Prize amount must be greater than zero.");
  }
  return raw;
}

export function formatRawAmount(raw: bigint, decimals: number): string {
  if (decimals === 0) {
    return raw.toString();
  }
  const negative = raw < BigInt(0);
  const value = negative ? -raw : raw;
  const base = BigInt(10) ** BigInt(decimals);
  const whole = value / base;
  const fraction = (value % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  const formatted = fraction.length > 0 ? `${whole}.${fraction}` : whole.toString();
  return negative ? `-${formatted}` : formatted;
}

export function rawAmountToUiNumber(raw: bigint, decimals: number): number {
  return Number(formatRawAmount(raw, decimals));
}

export function decodeMintDecimals(data: Uint8Array): number {
  if (data.length < 45) {
    throw new Error("Mint account data is truncated.");
  }
  return data[44] ?? 0;
}

export function decodeTokenAccountAmount(data: Uint8Array): bigint {
  if (data.length < 72) {
    throw new Error("Token account data is truncated.");
  }
  let amount = BigInt(0);
  for (let index = 0; index < 8; index += 1) {
    amount |= BigInt(data[64 + index] ?? 0) << BigInt(8 * index);
  }
  return amount;
}

export function decodeTokenAccountOwner(data: Uint8Array): Uint8Array {
  if (data.length < 64) {
    throw new Error("Token account data is truncated.");
  }
  return data.subarray(32, 64);
}
