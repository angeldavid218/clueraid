export function explorerTxUrl(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export function explorerAddressUrl(value: string): string {
  return `https://explorer.solana.com/address/${value}?cluster=devnet`;
}
