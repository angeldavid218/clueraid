export function redactSensitiveText(value: string): string {
  return value
    .replaceAll(/token=[^&\s"'\\]+/gi, "token=REDACTED")
    .replaceAll(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer REDACTED");
}

export function containsNeedle(haystack: string, needle: string): boolean {
  return needle.length > 0 && haystack.includes(needle);
}
