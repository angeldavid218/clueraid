import { isZeroBytes } from "@/lib/solana/bytes";

/**
 * Published client canonical form from SYSTEM_ARCHITECTURE.md:
 * NFKC, trim, collapse internal whitespace, ASCII-lowercase, then exactly 32 bytes.
 * Values longer than 32 UTF-8 bytes are rejected rather than truncated.
 * M10 fixtures used raw 32-byte markers; browser phrases use this published form.
 */
export function canonicalizeSecretPhrase(input: string): string {
  return input
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export function encodeCanonicalSecret(input: string): Uint8Array {
  const canonical = canonicalizeSecretPhrase(input);
  if (canonical.length === 0) {
    throw new Error("Enter a secret value before encoding.");
  }
  const encoded = new TextEncoder().encode(canonical);
  if (encoded.length > 32) {
    throw new Error(
      "The canonical answer or guess is longer than 32 UTF-8 bytes.",
    );
  }
  const bytes = new Uint8Array(32);
  bytes.set(encoded);
  if (isZeroBytes(bytes)) {
    throw new Error("The encoded value must not be all zero.");
  }
  return bytes;
}
