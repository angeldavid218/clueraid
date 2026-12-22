//! Hostile test fixture for M3.1. It is not part of ClueRaid.
//!
//! It owns none of the accounts it is handed. It does what a stranger's
//! program could do to get around a rule that an instruction must be alone in
//! its transaction:
//!
//! * `[0x00, lo, hi]`: read four bytes of account 0 at that offset and hand
//!   them back as a custom error code, the one value a rejected call still
//!   returns to its sender.
//! * `[0x10]`: report what this program sees of its own invocation (stack
//!   height, instruction count, index of the running transaction-level
//!   instruction) as a custom error code. Account 0 is the Instructions sysvar.
//! * `[0x11]`: call itself with `[0x10]`, so the report comes from one level
//!   down. Accounts: Instructions sysvar, this program.
//! * `[0x20, data..]`: forward `data` to the program in account 0 as a CPI,
//!   with the remaining accounts and the privileges they arrived with.
//! * `[0x21, n, first(n bytes).., second..]`: two such CPIs in a row, with the
//!   same accounts. This is "guess, then sanitize" inside one instruction.

#![allow(deprecated)]

use solana_program::{
    account_info::AccountInfo,
    entrypoint,
    entrypoint::ProgramResult,
    instruction::{get_stack_height, AccountMeta, Instruction},
    program::invoke,
    program_error::ProgramError,
    pubkey::Pubkey,
    sysvar::instructions::{load_current_index_checked, load_instruction_at_checked},
};

entrypoint!(process);

/// Set on every report code so it cannot be mistaken for another error.
pub const REPORT_MARKER: u32 = 0x4000_0000;

fn forward(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (target, rest) = accounts
        .split_first()
        .ok_or(ProgramError::NotEnoughAccountKeys)?;
    let instruction = Instruction {
        program_id: *target.key,
        accounts: rest
            .iter()
            .map(|account| AccountMeta {
                pubkey: *account.key,
                is_signer: account.is_signer,
                is_writable: account.is_writable,
            })
            .collect(),
        data: data.to_vec(),
    };
    invoke(&instruction, accounts)
}

fn report(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
    let sysvar = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
    let height = get_stack_height() as u32;
    let length = sysvar.data_len();
    let mut flags: u32 = 0;
    let mut count: u32 = 0;
    let mut current: u32 = 0;
    if solana_program::sysvar::instructions::check_id(sysvar.key) {
        flags |= 4;
    }
    if length >= 4 && flags & 4 != 0 {
        flags |= 2;
        {
            let data = sysvar.try_borrow_data()?;
            count = u16::from_le_bytes([data[0], data[1]]) as u32;
        }
        current = load_current_index_checked(sysvar)? as u32;
        if let Ok(entry) = load_instruction_at_checked(current as usize, sysvar) {
            if entry.program_id == *program_id {
                flags |= 1;
            }
        }
    }
    Err(ProgramError::Custom(
        REPORT_MARKER
            | (height & 0xf) << 24
            | (count & 0xff) << 16
            | (current & 0xff) << 8
            | flags,
    ))
}

fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    match data {
        [0x00, low, high] => {
            let offset = u16::from_le_bytes([*low, *high]) as usize;
            let target = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
            let bytes = target.try_borrow_data()?;
            let chunk = bytes
                .get(offset..offset + 4)
                .ok_or(ProgramError::InvalidInstructionData)?;
            let mut value = [0u8; 4];
            value.copy_from_slice(chunk);
            Err(ProgramError::Custom(u32::from_le_bytes(value)))
        }
        [0x10] => report(program_id, accounts),
        [0x11] => {
            let [sysvar, this_program] = accounts else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            let instruction = Instruction {
                program_id: *this_program.key,
                accounts: vec![AccountMeta::new_readonly(*sysvar.key, false)],
                data: vec![0x10],
            };
            invoke(&instruction, &[sysvar.clone(), this_program.clone()])
        }
        [0x20, rest @ ..] => forward(accounts, rest),
        [0x21, first_len, rest @ ..] => {
            let split = *first_len as usize;
            if split > rest.len() {
                return Err(ProgramError::InvalidInstructionData);
            }
            forward(accounts, &rest[..split])?;
            forward(accounts, &rest[split..])
        }
        _ => Err(ProgramError::InvalidInstructionData),
    }
}
