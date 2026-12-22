import {
  address,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
} from "@solana/kit";
import { u64Le } from "@/lib/solana/bytes";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  CLUERAID_PROGRAM_ID,
  DELEGATION_PROGRAM_ID,
  PERMISSION_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@/lib/solana/program";

const addressEncoder = getAddressEncoder();

export type ChallengeAddresses = {
  challengeId: bigint;
  challenge: Address;
  challengeBump: number;
  session: Address;
  sessionBump: number;
  vaultAuthority: Address;
  vaultAuthorityBump: number;
  vault: Address;
};

async function pda(
  programAddress: string,
  seeds: Uint8Array[],
): Promise<{ address: Address; bump: number }> {
  const [derived, bump] = await getProgramDerivedAddress({
    programAddress: address(programAddress),
    seeds,
  });
  return { address: derived, bump };
}

export async function deriveChallengeAddress(
  challengeId: bigint,
  programId = CLUERAID_PROGRAM_ID,
): Promise<Address> {
  const challenge = await pda(programId, [
    new TextEncoder().encode("challenge"),
    u64Le(challengeId),
  ]);
  return challenge.address;
}

export async function deriveChallengeAddresses(
  challengeId: bigint,
  mint: string,
  programId = CLUERAID_PROGRAM_ID,
): Promise<ChallengeAddresses> {
  const idSeed = u64Le(challengeId);
  const challenge = await pda(programId, [
    new TextEncoder().encode("challenge"),
    idSeed,
  ]);
  const session = await pda(programId, [
    new TextEncoder().encode("session"),
    idSeed,
  ]);
  const vaultAuthority = await pda(programId, [
    new TextEncoder().encode("vault"),
    idSeed,
  ]);
  const vault = await deriveAssociatedTokenAddress(vaultAuthority.address, mint);
  return {
    challengeId,
    challenge: challenge.address,
    challengeBump: challenge.bump,
    session: session.address,
    sessionBump: session.bump,
    vaultAuthority: vaultAuthority.address,
    vaultAuthorityBump: vaultAuthority.bump,
    vault,
  };
}

export async function deriveAssociatedTokenAddress(
  owner: string,
  mint: string,
): Promise<Address> {
  const derived = await pda(ASSOCIATED_TOKEN_PROGRAM_ID, [
    new Uint8Array(addressEncoder.encode(address(owner))),
    new Uint8Array(addressEncoder.encode(address(TOKEN_PROGRAM_ID))),
    new Uint8Array(addressEncoder.encode(address(mint))),
  ]);
  return derived.address;
}

export async function deriveDelegationAccounts(session: string): Promise<{
  buffer: Address;
  record: Address;
  metadata: Address;
}> {
  const sessionBytes = new Uint8Array(
    addressEncoder.encode(address(session)),
  );
  const buffer = await pda(CLUERAID_PROGRAM_ID, [
    new TextEncoder().encode("buffer"),
    sessionBytes,
  ]);
  const record = await pda(DELEGATION_PROGRAM_ID, [
    new TextEncoder().encode("delegation"),
    sessionBytes,
  ]);
  const metadata = await pda(DELEGATION_PROGRAM_ID, [
    new TextEncoder().encode("delegation-metadata"),
    sessionBytes,
  ]);
  return {
    buffer: buffer.address,
    record: record.address,
    metadata: metadata.address,
  };
}

export async function derivePermissionAddress(session: string): Promise<Address> {
  const derived = await pda(PERMISSION_PROGRAM_ID, [
    new TextEncoder().encode("permission:"),
    new Uint8Array(addressEncoder.encode(address(session))),
  ]);
  return derived.address;
}
