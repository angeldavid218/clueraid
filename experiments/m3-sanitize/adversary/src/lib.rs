//! Hostile test fixture for M3. It is not part of ClueRaid.
//!
//! It owns none of the accounts it is handed. It tries two things a stranger
//! could try against a private Session on the rollup:
//!
//! * mode 0: read four bytes of an account and hand them back as a custom
//!   error code, the one value a rejected call still returns to its sender.
//! * modes 1 and 2: ask the Magic program to commit, or commit and
//!   undelegate, an account this program does not own.

use solana_program::{
    account_info::AccountInfo,
    entrypoint,
    entrypoint::ProgramResult,
    instruction::{AccountMeta, Instruction},
    program::invoke,
    program_error::ProgramError,
    pubkey::Pubkey,
};

entrypoint!(process);

fn process(_program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    match data {
        [0, low, high] => {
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
        [mode @ (1 | 2)] => {
            let [payer, context, target, magic_program] = accounts else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            let instruction = Instruction {
                program_id: *magic_program.key,
                accounts: vec![
                    AccountMeta::new(*payer.key, true),
                    AccountMeta::new(*context.key, false),
                    AccountMeta {
                        pubkey: *target.key,
                        is_signer: false,
                        is_writable: *mode == 2,
                    },
                ],
                data: u32::from(*mode).to_le_bytes().to_vec(),
            };
            invoke(
                &instruction,
                &[payer.clone(), context.clone(), target.clone(), magic_program.clone()],
            )
        }
        _ => Err(ProgramError::InvalidInstructionData),
    }
}
