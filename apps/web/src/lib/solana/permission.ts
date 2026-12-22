import { getAddressEncoder, address } from "@solana/kit";
import { bytesEqual } from "@/lib/solana/bytes";
import {
  CLUERAID_PROGRAM_ID,
  PERMISSION_ACCOUNT_OFFSET,
  PERMISSION_HEADER,
  PERMISSION_MEMBER_SIZE,
  PERMISSION_PRIVATE_OFFSET,
  PERMISSION_PROGRAM_ID,
} from "@/lib/solana/program";

export type PermissionInspection = {
  ownerOk: boolean;
  namesSession: boolean;
  isPrivate: boolean;
  membersEmpty: boolean;
  readyForSeal: boolean;
};

export function inspectPermissionAccount(input: {
  owner: string | null;
  data: Uint8Array | null;
  session: string;
}): PermissionInspection {
  const ownerOk = input.owner === PERMISSION_PROGRAM_ID;
  if (!ownerOk || !input.data || input.data.length < PERMISSION_HEADER) {
    return {
      ownerOk,
      namesSession: false,
      isPrivate: false,
      membersEmpty: false,
      readyForSeal: false,
    };
  }

  const sessionBytes = new Uint8Array(
    getAddressEncoder().encode(address(input.session)),
  );
  const namesSession = bytesEqual(
    input.data.subarray(
      PERMISSION_ACCOUNT_OFFSET,
      PERMISSION_PRIVATE_OFFSET,
    ),
    sessionBytes,
  );
  const isPrivate = input.data[PERMISSION_PRIVATE_OFFSET] === 1;
  const members = input.data.subarray(PERMISSION_HEADER);
  const layoutOk = members.length % PERMISSION_MEMBER_SIZE === 0;
  const programBytes = new Uint8Array(
    getAddressEncoder().encode(address(CLUERAID_PROGRAM_ID)),
  );
  let membersEmpty = layoutOk;
  if (layoutOk) {
    for (let offset = 0; offset < members.length; offset += PERMISSION_MEMBER_SIZE) {
      const entry = members.subarray(offset, offset + PERMISSION_MEMBER_SIZE);
      const ownerProgramMember =
        entry[0] === 0 && bytesEqual(entry.subarray(1), programBytes);
      if (!ownerProgramMember) {
        membersEmpty = false;
        break;
      }
    }
  }

  return {
    ownerOk,
    namesSession,
    isPrivate,
    membersEmpty,
    readyForSeal: ownerOk && namesSession && isPrivate && membersEmpty,
  };
}

/**
 * After `set_private`, the TEE hides both Session and the permission account
 * from every wallet reader, including the creator. A missing read is therefore
 * the expected private empty-member outcome. `seal_answer` still enforces the
 * on-chain private check.
 */
export function permissionReadAllowsSeal(input: {
  owner: string | null;
  data: Uint8Array | null;
  session: string;
}): boolean {
  if (!input.owner || !input.data) {
    return true;
  }
  return inspectPermissionAccount(input).readyForSeal;
}
