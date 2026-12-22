//! ClueRaid integrated game program.
//!
//! Option B: `Challenge` and the SPL vault stay on L1. One `Session` is
//! delegated to the public MagicBlock TEE, holds the sealed answer, latches
//! the first matching guess, is wiped in its own transaction, and is then
//! committed and undelegated in a later transaction.
//!
//! Settlement is L1: `finalize` copies the sanitized winner onto `Challenge`,
//! `claim` pays `Challenge.winner`, and `refund` pays `Challenge.creator`
//! without loading `Session`.
//!
//! This program does not expose a path that creates an undelegated session,
//! writes a winner chosen by a client, or assigns a winner outside gameplay.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{get_stack_height, TRANSACTION_LEVEL_STACK_HEIGHT};
use anchor_lang::system_program::{create_account, CreateAccount};
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};
use ephemeral_rollups_sdk::{
    access_control::{
        instructions::{CreateEphemeralPermissionCpi, UpdateEphemeralPermissionCpi},
        structs::{EphemeralMembersArgs, EphemeralPermission, Member, PERMISSION_SEED},
    },
    anchor::{commit, delegate},
    consts::{MAGIC_ACCOUNT_VAULT_ID, MAGIC_CONTEXT_ID, MAGIC_PROGRAM_ID, PERMISSION_PROGRAM_ID},
    cpi::{undelegate_account, DelegateConfig},
    ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder},
    magic_accounts,
};
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

declare_id!("Fwb7CgKHFRRFgbSn9ZYRvgb3J2yc9tnq1M69B7WmhMM2");

pub const CHALLENGE_SEED: &[u8] = b"challenge";
pub const SESSION_SEED: &[u8] = b"session";
pub const VAULT_SEED: &[u8] = b"vault";

pub const ACTIVE: u8 = 1;
pub const CHALLENGE_SETTLED: u8 = 2;
pub const CLAIMED: u8 = 3;
pub const REFUNDED: u8 = 4;

pub const OPEN: u8 = 0;
pub const SESSION_SETTLED: u8 = 1;

pub const ROLLBACK_NONE: u8 = 0;

pub const MAX_ATTEMPTS: usize = 16;
pub const CLUE_URI_MAX: usize = 128;

/// 8-byte discriminator plus the fixed session fields.
pub const SESSION_SPACE: u64 = 8 + 8 + 32 + 1 + 32 + 32 + (32 * 16) + 1 + 1;
pub const STATUS_OFFSET: usize = 48;
pub const ANSWER_OFFSET: usize = 81;
pub const ANSWER_END: usize = 113;

pub const PERMISSION_HEADER: usize = 35;
pub const PERMISSION_ACCOUNT_OFFSET: usize = 2;
pub const PERMISSION_PRIVATE_OFFSET: usize = 34;

pub const TEE_VALIDATOR: Pubkey = pubkey!("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
pub const DEFAULT_VALIDATOR: Pubkey = pubkey!("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
pub const DELEGATION_PROGRAM_ID: Pubkey = pubkey!("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");

pub const INSTRUCTIONS_SYSVAR_ID: Pubkey = pubkey!("Sysvar1nstructions1111111111111111111111111");
pub const COMPUTE_BUDGET_ID: Pubkey = pubkey!("ComputeBudget111111111111111111111111111111");
pub const ALLOWED_COMPUTE_BUDGET_TAGS: [u8; 2] = [2, 3];
pub const MAX_ISOLATED_TRANSACTION_INSTRUCTIONS: usize = 3;

/// Borsh length of a Challenge account whose `clue_uri` is `clue_len` bytes.
/// Allocating the serialized length, rather than the 128-byte maximum, keeps
/// the public account bytes equal to the Option B decoder's field walk.
pub const fn challenge_space(clue_len: usize) -> usize {
    8 + 8 + 32 + 32 + 32 + 8 + 8 + 4 + clue_len + 1 + 32 + 32 + 32 + 1 + 1
}

#[program]
pub mod clueraid {
    use super::*;

    /// L1. Creates Challenge, Session, and the vault, moves the prize in, and
    /// delegates Session to the public TEE, all in this one instruction.
    pub fn initialize_and_delegate(
        ctx: Context<InitializeAndDelegate>,
        challenge_id: u64,
        expires_at: i64,
        prize_amount: u64,
        clue_uri: Vec<u8>,
    ) -> Result<()> {
        let presented = ctx.accounts.validator.key();
        require!(presented == TEE_VALIDATOR, GameError::WrongValidator);
        require!(presented != DEFAULT_VALIDATOR, GameError::WrongValidator);
        require!(presented != Pubkey::default(), GameError::WrongValidator);
        require!(prize_amount > 0, GameError::ZeroAmount);
        require!(clue_uri.len() <= CLUE_URI_MAX, GameError::ClueTooLong);
        let now = Clock::get()?.unix_timestamp;
        require!(expires_at > now, GameError::DeadlineNotFuture);
        require!(
            ctx.accounts.creator_token.amount >= prize_amount,
            GameError::InsufficientFunds
        );
        require!(
            ctx.accounts.owner_program.key() == id(),
            GameError::BadDelegationAccount
        );
        require!(
            ctx.accounts.delegation_program.key() == DELEGATION_PROGRAM_ID,
            GameError::BadDelegationAccount
        );
        require!(
            ctx.accounts.mint.to_account_info().owner == &ctx.accounts.token_program.key(),
            GameError::VaultMismatch
        );

        let id_bytes = challenge_id.to_le_bytes();
        let (session_pda, session_bump) =
            Pubkey::find_program_address(&[SESSION_SEED, id_bytes.as_ref()], &id());
        require!(
            session_pda == ctx.accounts.session.key(),
            GameError::SessionPda
        );
        require!(session_bump == ctx.bumps.session, GameError::SessionPda);
        require!(
            *ctx.accounts.session.owner == ctx.accounts.system_program.key(),
            GameError::SessionNotFresh
        );
        require!(
            ctx.accounts.session.data_is_empty(),
            GameError::SessionNotFresh
        );
        require!(
            ctx.accounts.session.lamports() == 0,
            GameError::SessionNotFresh
        );

        let (buffer_pda, _) = Pubkey::find_program_address(
            &[b"buffer", ctx.accounts.session.key().as_ref()],
            &id(),
        );
        require!(
            buffer_pda == ctx.accounts.buffer_session.key(),
            GameError::BadDelegationAccount
        );
        let (record_pda, _) = Pubkey::find_program_address(
            &[b"delegation", ctx.accounts.session.key().as_ref()],
            &DELEGATION_PROGRAM_ID,
        );
        require!(
            record_pda == ctx.accounts.delegation_record_session.key(),
            GameError::BadDelegationAccount
        );
        let (metadata_pda, _) = Pubkey::find_program_address(
            &[b"delegation-metadata", ctx.accounts.session.key().as_ref()],
            &DELEGATION_PROGRAM_ID,
        );
        require!(
            metadata_pda == ctx.accounts.delegation_metadata_session.key(),
            GameError::BadDelegationAccount
        );

        let challenge = &mut ctx.accounts.challenge;
        challenge.challenge_id = challenge_id;
        challenge.creator = ctx.accounts.creator.key();
        challenge.mint = ctx.accounts.mint.key();
        challenge.vault = ctx.accounts.vault.key();
        challenge.expires_at = expires_at;
        challenge.prize_amount = prize_amount;
        challenge.clue_uri = clue_uri;
        challenge.status = ACTIVE;
        challenge.winner = Pubkey::default();
        challenge.session = ctx.accounts.session.key();
        challenge.rent_payer = ctx.accounts.creator.key();
        challenge.rollback = ROLLBACK_NONE;
        challenge.bump = ctx.bumps.challenge;

        let permission_rent = magic_accounts::rent(EphemeralPermission::size_of(0) as u32);
        let lamports = Rent::get()?
            .minimum_balance(SESSION_SPACE as usize)
            .checked_add(permission_rent)
            .ok_or(GameError::Overflow)?;
        let bump_seed = [session_bump];
        create_account(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.key(),
                CreateAccount {
                    from: ctx.accounts.creator.to_account_info(),
                    to: ctx.accounts.session.to_account_info(),
                },
                &[&[SESSION_SEED, id_bytes.as_ref(), bump_seed.as_ref()]],
            ),
            lamports,
            SESSION_SPACE,
            &id(),
        )?;
        require!(ctx.accounts.session.owner == &id(), GameError::SessionOwner);
        require!(
            ctx.accounts.session.data_len() == SESSION_SPACE as usize,
            GameError::SessionSize
        );

        let session_state = Session {
            challenge_id,
            creator: ctx.accounts.creator.key(),
            status: OPEN,
            winner: Pubkey::default(),
            answer: [0; 32],
            attempts: [Pubkey::default(); MAX_ATTEMPTS],
            attempt_count: 0,
            bump: session_bump,
        };
        {
            let mut data = ctx.accounts.session.try_borrow_mut_data()?;
            session_state.try_serialize(&mut data.as_mut())?;
        }

        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.creator_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.creator.to_account_info(),
                },
            ),
            prize_amount,
            ctx.accounts.mint.decimals,
        )?;

        ctx.accounts.delegate_session(
            &ctx.accounts.creator,
            &[SESSION_SEED, id_bytes.as_ref()],
            DelegateConfig {
                commit_frequency_ms: 0,
                validator: Some(TEE_VALIDATOR),
            },
        )?;
        Ok(())
    }

    /// TEE. Creates the rollup permission account, public, with no members.
    /// Returns success when it already exists.
    pub fn init_permission(ctx: Context<PermissionContext>) -> Result<()> {
        let permission = &ctx.accounts.permission;
        if permission.lamports() > 0 || !permission.data_is_empty() {
            return Ok(());
        }
        let id_bytes = ctx.accounts.session.challenge_id.to_le_bytes();
        let bump = [ctx.accounts.session.bump];
        let signers: [&[u8]; 3] = [SESSION_SEED, &id_bytes, &bump];
        CreateEphemeralPermissionCpi {
            payer: ctx.accounts.session.to_account_info(),
            permissioned_account: ctx.accounts.session.to_account_info(),
            permission: ctx.accounts.permission.to_account_info(),
            vault: ctx.accounts.magic_vault.to_account_info(),
            magic_program: ctx.accounts.magic_program.to_account_info(),
            permission_program: ctx.accounts.permission_program.to_account_info(),
            args: EphemeralMembersArgs {
                is_private: false,
                members: Vec::<Member>::new(),
            },
        }
        .invoke_signed(&[&signers])?;
        Ok(())
    }

    /// TEE. Turns privacy on with an empty member list.
    pub fn set_private(ctx: Context<PermissionContext>) -> Result<()> {
        require!(
            ctx.accounts.session.status == OPEN,
            GameError::SessionNotOpen
        );
        require!(
            ctx.accounts.session.answer == [0; 32],
            GameError::AlreadySealed
        );
        let id_bytes = ctx.accounts.session.challenge_id.to_le_bytes();
        let bump = [ctx.accounts.session.bump];
        let signers: [&[u8]; 3] = [SESSION_SEED, &id_bytes, &bump];
        UpdateEphemeralPermissionCpi {
            payer: ctx.accounts.session.to_account_info(),
            permissioned_account: ctx.accounts.session.to_account_info(),
            permission: ctx.accounts.permission.to_account_info(),
            vault: ctx.accounts.magic_vault.to_account_info(),
            magic_program: ctx.accounts.magic_program.to_account_info(),
            permission_program: ctx.accounts.permission_program.to_account_info(),
            authority: ctx.accounts.session.to_account_info(),
            authority_is_signer: false,
            args: EphemeralMembersArgs {
                is_private: true,
                members: Vec::<Member>::new(),
            },
        }
        .invoke_signed(&[&signers])?;
        Ok(())
    }

    /// TEE. Stores the answer once. Rejected unless the permission account
    /// already reports private with no wallet member. Logs nothing.
    pub fn seal_answer(ctx: Context<SealAnswer>, answer: [u8; 32]) -> Result<()> {
        require_magic_context(&ctx.accounts.magic_context, &ctx.accounts.magic_program)?;
        let session = &ctx.accounts.session;
        require!(
            session.creator == ctx.accounts.creator.key(),
            GameError::NotCreator
        );
        require!(session.status == OPEN, GameError::SessionNotOpen);
        require!(session.answer == [0; 32], GameError::AlreadySealed);
        require!(
            session.winner == Pubkey::default(),
            GameError::WinnerAlreadySet
        );
        require!(answer != [0; 32], GameError::ZeroValue);
        require_private_without_members(&ctx.accounts.permission, &ctx.accounts.session.key())?;
        ctx.accounts.session.answer = answer;
        Ok(())
    }

    /// TEE. Records the signer as an attempt and latches the first match.
    /// The guess is compared and dropped. It is never stored or logged.
    pub fn submit_guess(ctx: Context<SubmitGuess>, guess: [u8; 32]) -> Result<()> {
        require_isolated(
            &ctx.accounts.instructions,
            instruction::SubmitGuess::DISCRIMINATOR,
        )?;
        require_magic_context(&ctx.accounts.magic_context, &ctx.accounts.magic_program)?;
        let player = ctx.accounts.player.key();
        let session = &mut ctx.accounts.session;
        require!(session.status == OPEN, GameError::SessionNotOpen);
        require!(player != session.creator, GameError::CreatorCannotPlay);
        require!(guess != [0; 32], GameError::ZeroValue);
        let count = session.attempt_count as usize;
        require!(count < MAX_ATTEMPTS, GameError::AttemptsFull);
        require!(
            !session.attempts[..count].iter().any(|key| *key == player),
            GameError::AlreadyAttempted
        );

        let mut difference: u8 = 0;
        for index in 0..32 {
            difference |= guess[index] ^ session.answer[index];
        }
        let mut occupied: u8 = 0;
        for byte in session.winner.to_bytes().iter() {
            occupied |= *byte;
        }
        let take = zero_mask(difference) & zero_mask(occupied);
        let candidate = player.to_bytes();
        let mut winner = session.winner.to_bytes();
        for index in 0..32 {
            winner[index] = (winner[index] & !take) | (candidate[index] & take);
        }
        session.winner = Pubkey::new_from_array(winner);

        session.attempts[count] = player;
        session.attempt_count = session
            .attempt_count
            .checked_add(1)
            .ok_or(GameError::Overflow)?;
        Ok(())
    }

    /// TEE. Any payer. Zeroes the answer and marks the session settled.
    pub fn sanitize(ctx: Context<Sanitize>) -> Result<()> {
        require_isolated(
            &ctx.accounts.instructions,
            instruction::Sanitize::DISCRIMINATOR,
        )?;
        require_magic_context(&ctx.accounts.magic_context, &ctx.accounts.magic_program)?;
        let session = &mut ctx.accounts.session;
        require!(session.status == OPEN, GameError::SessionNotOpen);
        require!(session.winner != Pubkey::default(), GameError::NoWinner);
        require!(session.winner != session.creator, GameError::CreatorWinner);
        require!(session.answer != [0; 32], GameError::NotSealed);
        for byte in session.answer.iter_mut() {
            *byte = 0;
        }
        session.status = SESSION_SETTLED;
        Ok(())
    }

    /// TEE. Any payer. Schedules commit and undelegation of the wiped image.
    pub fn undelegate(ctx: Context<Undelegate>) -> Result<()> {
        require!(
            ctx.accounts.magic_context.key() == MAGIC_CONTEXT_ID,
            GameError::WrongMagicContext
        );
        require!(
            ctx.accounts.magic_program.key() == MAGIC_PROGRAM_ID,
            GameError::WrongMagicContext
        );
        require!(
            ctx.accounts.magic_context.owner == &MAGIC_PROGRAM_ID,
            GameError::MagicContextRejected
        );
        {
            let account = ctx.accounts.session.to_account_info();
            let data = account.try_borrow_data()?;
            require!(
                data.len() == SESSION_SPACE as usize,
                GameError::SessionSize
            );
            require!(
                data[STATUS_OFFSET] == SESSION_SETTLED,
                GameError::SessionNotSettled
            );
            require!(
                data[ANSWER_OFFSET..ANSWER_END].iter().all(|byte| *byte == 0),
                GameError::SensitiveResidue
            );
        }
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[ctx.accounts.session.to_account_info()])
        .build_and_invoke()
        .map_err(|_| error!(GameError::UndelegateFailed))?;
        Ok(())
    }

    /// L1 callback from the delegation program. Copies the committed bytes and
    /// changes nothing else. A write here fails the settlement with `0x7`.
    pub fn process_undelegation(
        ctx: Context<InitializeAfterUndelegation>,
        account_seeds: Vec<Vec<u8>>,
    ) -> Result<()> {
        undelegate_account(
            &ctx.accounts.base_account.to_account_info(),
            &id(),
            &ctx.accounts.buffer.to_account_info(),
            &ctx.accounts.payer.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            account_seeds,
        )
        .map_err(|_| error!(GameError::UndelegateFailed))?;
        Ok(())
    }

    /// Copies the session winner onto Challenge. Moves no tokens.
    /// The deadline is not checked. Finalize stays legal after `expires_at`
    /// for as long as Challenge is still Active.
    pub fn finalize(ctx: Context<Finalize>, challenge_id: u64) -> Result<()> {
        let challenge = &ctx.accounts.challenge;
        require!(challenge.status == ACTIVE, GameError::NotActive);
        require!(
            challenge.challenge_id == challenge_id,
            GameError::SessionMismatch
        );
        require!(
            challenge.session == ctx.accounts.session.key(),
            GameError::SessionMismatch
        );

        let session = &ctx.accounts.session;
        require!(
            session.challenge_id == challenge_id,
            GameError::SessionMismatch
        );
        require!(
            session.creator == challenge.creator,
            GameError::SessionMismatch
        );
        require!(session.bump == ctx.bumps.session, GameError::SessionMismatch);
        require!(
            session.status == SESSION_SETTLED,
            GameError::SessionNotSettled
        );
        require!(session.answer == [0; 32], GameError::SensitiveResidue);
        require!(session.winner != Pubkey::default(), GameError::NoWinner);
        require!(
            session.winner != challenge.creator,
            GameError::CreatorWinner
        );

        let winner = session.winner;
        let challenge = &mut ctx.accounts.challenge;
        challenge.winner = winner;
        challenge.status = CHALLENGE_SETTLED;
        Ok(())
    }

    /// Pays `prize_amount` to the stored winner and marks the challenge Claimed.
    /// Session is not an account of this instruction.
    pub fn claim(ctx: Context<Claim>, challenge_id: u64) -> Result<()> {
        let challenge = &ctx.accounts.challenge;
        require!(
            challenge.challenge_id == challenge_id,
            GameError::SessionMismatch
        );
        require!(
            challenge.status == CHALLENGE_SETTLED,
            GameError::NotSettled
        );
        require!(
            ctx.accounts.winner.key() == challenge.winner,
            GameError::BadWinner
        );
        let amount = challenge.prize_amount;
        require!(
            ctx.accounts.vault.amount >= amount,
            GameError::InsufficientFunds
        );

        ctx.accounts.challenge.status = CLAIMED;
        pay_vault(
            &ctx.accounts.token_program,
            &ctx.accounts.vault,
            &ctx.accounts.mint,
            &ctx.accounts.destination,
            &ctx.accounts.vault_authority,
            challenge_id,
            ctx.bumps.vault_authority,
            amount,
        )
    }

    /// Pays `prize_amount` to the creator once the deadline has passed.
    /// Session is not an account of this instruction and is not read.
    pub fn refund(ctx: Context<Refund>, challenge_id: u64) -> Result<()> {
        let challenge = &ctx.accounts.challenge;
        require!(
            challenge.challenge_id == challenge_id,
            GameError::SessionMismatch
        );
        require!(challenge.status == ACTIVE, GameError::NotActive);
        let now = Clock::get()?.unix_timestamp;
        require!(now >= challenge.expires_at, GameError::NotExpired);
        let amount = challenge.prize_amount;
        require!(
            ctx.accounts.vault.amount >= amount,
            GameError::InsufficientFunds
        );

        ctx.accounts.challenge.status = REFUNDED;
        pay_vault(
            &ctx.accounts.token_program,
            &ctx.accounts.vault,
            &ctx.accounts.mint,
            &ctx.accounts.destination,
            &ctx.accounts.vault_authority,
            challenge_id,
            ctx.bumps.vault_authority,
            amount,
        )
    }
}

fn pay_vault<'info>(
    token_program: &Program<'info, Token>,
    vault: &Account<'info, TokenAccount>,
    mint: &Account<'info, Mint>,
    destination: &Account<'info, TokenAccount>,
    vault_authority: &UncheckedAccount<'info>,
    challenge_id: u64,
    bump: u8,
    amount: u64,
) -> Result<()> {
    let id_bytes = challenge_id.to_le_bytes();
    let bump_seed = [bump];
    let seeds = [VAULT_SEED, id_bytes.as_ref(), bump_seed.as_ref()];
    token::transfer_checked(
        CpiContext::new_with_signer(
            token_program.key(),
            TransferChecked {
                from: vault.to_account_info(),
                mint: mint.to_account_info(),
                to: destination.to_account_info(),
                authority: vault_authority.to_account_info(),
            },
            &[&seeds],
        ),
        amount,
        mint.decimals,
    )
}

/// 0xff when `value` is zero, 0x00 otherwise. No branch.
#[inline(never)]
fn zero_mask(value: u8) -> u8 {
    ((value as u16).wrapping_sub(1) >> 8) as u8
}

fn require_isolated(instructions: &UncheckedAccount, discriminator: &[u8]) -> Result<()> {
    require!(
        get_stack_height() == TRANSACTION_LEVEL_STACK_HEIGHT,
        GameError::NestedInvocation
    );
    require!(
        instructions.key() == INSTRUCTIONS_SYSVAR_ID,
        GameError::WrongInstructionsSysvar
    );
    let info = instructions.to_account_info();
    let count = {
        let data = info.try_borrow_data()?;
        require!(data.len() >= 4, GameError::InstructionsSysvarUnreadable);
        u16::from_le_bytes([data[0], data[1]]) as usize
    };
    require!(
        count >= 1 && count <= MAX_ISOLATED_TRANSACTION_INSTRUCTIONS,
        GameError::NotSoleInstruction
    );
    let current = load_current_index_checked(&info)
        .map_err(|_| error!(GameError::InstructionsSysvarUnreadable))? as usize;
    require!(current < count, GameError::InstructionsSysvarUnreadable);
    for index in 0..count {
        let entry = load_instruction_at_checked(index, &info)
            .map_err(|_| error!(GameError::InstructionsSysvarUnreadable))?;
        if index == current {
            require!(
                entry.program_id.to_bytes() == id().to_bytes()
                    && entry.data.len() >= discriminator.len()
                    && entry.data[..discriminator.len()] == *discriminator,
                GameError::NotSoleInstruction
            );
        } else {
            require!(
                entry.program_id.to_bytes() == COMPUTE_BUDGET_ID.to_bytes(),
                GameError::NotSoleInstruction
            );
            require!(
                entry
                    .data
                    .first()
                    .is_some_and(|tag| ALLOWED_COMPUTE_BUDGET_TAGS.contains(tag)),
                GameError::ComputeBudgetInstructionNotAllowed
            );
        }
    }
    Ok(())
}

fn require_magic_context(
    magic_context: &UncheckedAccount,
    magic_program: &UncheckedAccount,
) -> Result<()> {
    require!(
        magic_context.key() == MAGIC_CONTEXT_ID,
        GameError::WrongMagicContext
    );
    require!(
        magic_program.key() == MAGIC_PROGRAM_ID,
        GameError::WrongMagicContext
    );
    require!(
        magic_context.owner == &MAGIC_PROGRAM_ID,
        GameError::MagicContextRejected
    );
    Ok(())
}

fn require_private_without_members(
    permission: &UncheckedAccount,
    session: &Pubkey,
) -> Result<()> {
    require!(
        permission.owner == &PERMISSION_PROGRAM_ID,
        GameError::PermissionMissing
    );
    let data = permission.try_borrow_data()?;
    require!(data.len() >= PERMISSION_HEADER, GameError::PermissionMissing);
    require!(
        data[PERMISSION_ACCOUNT_OFFSET..PERMISSION_PRIVATE_OFFSET] == session.to_bytes(),
        GameError::PermissionWrongAccount
    );
    require!(
        data[PERMISSION_PRIVATE_OFFSET] == 1,
        GameError::PermissionNotPrivate
    );
    let members = &data[PERMISSION_HEADER..];
    require!(members.len() % Member::SIZE == 0, GameError::PermissionLayout);
    let owner_program = id().to_bytes();
    for entry in members.chunks_exact(Member::SIZE) {
        require!(
            entry[0] == 0 && entry[1..] == owner_program,
            GameError::PermissionHasMembers
        );
    }
    Ok(())
}

#[delegate]
#[derive(Accounts)]
#[instruction(challenge_id: u64, expires_at: i64, prize_amount: u64, clue_uri: Vec<u8>)]
pub struct InitializeAndDelegate<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(
        init,
        payer = creator,
        space = challenge_space(clue_uri.len()),
        seeds = [CHALLENGE_SEED, &challenge_id.to_le_bytes()],
        bump
    )]
    pub challenge: Account<'info, Challenge>,
    /// CHECK: created in the handler, then delegated. An Account wrapper
    /// cannot survive the owner change inside this same instruction.
    #[account(
        mut,
        del,
        seeds = [SESSION_SEED, &challenge_id.to_le_bytes()],
        bump
    )]
    pub session: UncheckedAccount<'info>,
    /// CHECK: PDA that owns the vault. Never delegated.
    #[account(seeds = [VAULT_SEED, &challenge_id.to_le_bytes()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(
        mut,
        constraint = creator_token.mint == mint.key() @ GameError::VaultMismatch,
        constraint = creator_token.owner == creator.key() @ GameError::VaultMismatch
    )]
    pub creator_token: Account<'info, TokenAccount>,
    #[account(
        init,
        payer = creator,
        associated_token::mint = mint,
        associated_token::authority = vault_authority
    )]
    pub vault: Account<'info, TokenAccount>,
    pub mint: Account<'info, Mint>,
    /// CHECK: compared with the TEE constant in the handler. Not optional.
    pub validator: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct PermissionContext<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, &session.challenge_id.to_le_bytes()],
        bump = session.bump,
        has_one = creator @ GameError::NotCreator
    )]
    pub session: Account<'info, Session>,
    /// CHECK: permission PDA of the session, created on the rollup.
    #[account(
        mut,
        seeds = [PERMISSION_SEED, session.key().as_ref()],
        bump,
        seeds::program = PERMISSION_PROGRAM_ID
    )]
    pub permission: UncheckedAccount<'info>,
    /// CHECK: permission program.
    #[account(address = PERMISSION_PROGRAM_ID)]
    pub permission_program: UncheckedAccount<'info>,
    /// CHECK: Magic account vault that receives rollup rent.
    #[account(mut, address = MAGIC_ACCOUNT_VAULT_ID)]
    pub magic_vault: UncheckedAccount<'info>,
    /// CHECK: Magic program.
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct SealAnswer<'info> {
    pub creator: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, &session.challenge_id.to_le_bytes()],
        bump = session.bump
    )]
    pub session: Account<'info, Session>,
    /// CHECK: permission PDA of the session. Owner and bytes are read in the handler.
    #[account(
        seeds = [PERMISSION_SEED, session.key().as_ref()],
        bump,
        seeds::program = PERMISSION_PROGRAM_ID
    )]
    pub permission: UncheckedAccount<'info>,
    /// CHECK: address and owner are checked in the handler.
    pub magic_context: UncheckedAccount<'info>,
    /// CHECK: address is checked in the handler.
    pub magic_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct SubmitGuess<'info> {
    pub player: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, &session.challenge_id.to_le_bytes()],
        bump = session.bump
    )]
    pub session: Account<'info, Session>,
    /// CHECK: address and owner are checked in the handler.
    pub magic_context: UncheckedAccount<'info>,
    /// CHECK: address is checked in the handler.
    pub magic_program: UncheckedAccount<'info>,
    /// CHECK: Instructions sysvar. The address is checked in the handler.
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Sanitize<'info> {
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, &session.challenge_id.to_le_bytes()],
        bump = session.bump
    )]
    pub session: Account<'info, Session>,
    /// CHECK: address and owner are checked in the handler.
    pub magic_context: UncheckedAccount<'info>,
    /// CHECK: address is checked in the handler.
    pub magic_program: UncheckedAccount<'info>,
    /// CHECK: Instructions sysvar. The address is checked in the handler.
    pub instructions: UncheckedAccount<'info>,
}

#[commit]
#[derive(Accounts)]
pub struct Undelegate<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, &session.challenge_id.to_le_bytes()],
        bump = session.bump
    )]
    pub session: Account<'info, Session>,
}

#[derive(Accounts)]
pub struct InitializeAfterUndelegation<'info> {
    /// CHECK: delegated session restored by the delegation program.
    #[account(mut)]
    pub base_account: UncheckedAccount<'info>,
    /// CHECK: canonical undelegation buffer. The SDK helper requires it to be
    /// a signer owned by the delegation program.
    #[account(
        seeds = [b"undelegate-buffer", base_account.key().as_ref()],
        bump,
        seeds::program = ephemeral_rollups_sdk::id()
    )]
    pub buffer: UncheckedAccount<'info>,
    /// CHECK: rent payer supplied by the delegation program.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
    /// CHECK: system program.
    #[account(address = anchor_lang::system_program::ID)]
    pub system_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(challenge_id: u64)]
pub struct Finalize<'info> {
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [CHALLENGE_SEED, &challenge_id.to_le_bytes()],
        bump = challenge.bump
    )]
    pub challenge: Account<'info, Challenge>,
    #[account(
        seeds = [SESSION_SEED, &challenge_id.to_le_bytes()],
        bump
    )]
    pub session: Account<'info, Session>,
}

#[derive(Accounts)]
#[instruction(challenge_id: u64)]
pub struct Claim<'info> {
    pub winner: Signer<'info>,
    #[account(
        mut,
        seeds = [CHALLENGE_SEED, &challenge_id.to_le_bytes()],
        bump = challenge.bump
    )]
    pub challenge: Account<'info, Challenge>,
    /// CHECK: PDA signer for the vault.
    #[account(seeds = [VAULT_SEED, &challenge_id.to_le_bytes()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(
        mut,
        constraint = vault.key() == challenge.vault @ GameError::VaultMismatch,
        constraint = vault.owner == vault_authority.key() @ GameError::VaultMismatch,
        constraint = vault.mint == challenge.mint @ GameError::VaultMismatch,
        constraint = vault.delegate.is_none() @ GameError::VaultMismatch
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        constraint = destination.key() != challenge.vault @ GameError::VaultMismatch,
        constraint = destination.mint == challenge.mint @ GameError::BadDestination,
        constraint = destination.owner == challenge.winner @ GameError::BadDestination
    )]
    pub destination: Account<'info, TokenAccount>,
    #[account(constraint = mint.key() == challenge.mint @ GameError::VaultMismatch)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(challenge_id: u64)]
pub struct Refund<'info> {
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [CHALLENGE_SEED, &challenge_id.to_le_bytes()],
        bump = challenge.bump
    )]
    pub challenge: Account<'info, Challenge>,
    /// CHECK: PDA signer for the vault.
    #[account(seeds = [VAULT_SEED, &challenge_id.to_le_bytes()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(
        mut,
        constraint = vault.key() == challenge.vault @ GameError::VaultMismatch,
        constraint = vault.owner == vault_authority.key() @ GameError::VaultMismatch,
        constraint = vault.mint == challenge.mint @ GameError::VaultMismatch,
        constraint = vault.delegate.is_none() @ GameError::VaultMismatch
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        constraint = destination.key() != challenge.vault @ GameError::VaultMismatch,
        constraint = destination.mint == challenge.mint @ GameError::BadDestination,
        constraint = destination.owner == challenge.creator @ GameError::BadDestination
    )]
    pub destination: Account<'info, TokenAccount>,
    #[account(constraint = mint.key() == challenge.mint @ GameError::VaultMismatch)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

#[account]
#[derive(InitSpace)]
pub struct Challenge {
    pub challenge_id: u64,
    pub creator: Pubkey,
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub expires_at: i64,
    pub prize_amount: u64,
    #[max_len(128)]
    pub clue_uri: Vec<u8>,
    pub status: u8,
    pub winner: Pubkey,
    pub session: Pubkey,
    pub rent_payer: Pubkey,
    pub rollback: u8,
    pub bump: u8,
}

#[account]
pub struct Session {
    pub challenge_id: u64,
    pub creator: Pubkey,
    pub status: u8,
    pub winner: Pubkey,
    pub answer: [u8; 32],
    pub attempts: [Pubkey; MAX_ATTEMPTS],
    pub attempt_count: u8,
    pub bump: u8,
}

#[error_code]
pub enum GameError {
    #[msg("validator is not the public tee")]
    WrongValidator,
    #[msg("session account is not a fresh system account")]
    SessionNotFresh,
    #[msg("session pda does not match the challenge id")]
    SessionPda,
    #[msg("session was not created for this program")]
    SessionOwner,
    #[msg("session size does not match the layout")]
    SessionSize,
    #[msg("delegation account is not the canonical pda")]
    BadDelegationAccount,
    #[msg("prize amount must be positive")]
    ZeroAmount,
    #[msg("clue uri longer than 128 bytes")]
    ClueTooLong,
    #[msg("deadline must be in the future")]
    DeadlineNotFuture,
    #[msg("insufficient token balance")]
    InsufficientFunds,
    #[msg("token account does not belong to this challenge")]
    VaultMismatch,
    #[msg("arithmetic overflow")]
    Overflow,
    #[msg("signer is not the session creator")]
    NotCreator,
    #[msg("magic context or magic program address is wrong")]
    WrongMagicContext,
    #[msg("magic context is not owned by the magic program")]
    MagicContextRejected,
    #[msg("session is not open")]
    SessionNotOpen,
    #[msg("answer is already sealed")]
    AlreadySealed,
    #[msg("winner is already set")]
    WinnerAlreadySet,
    #[msg("value must not be all zero")]
    ZeroValue,
    #[msg("permission account is missing")]
    PermissionMissing,
    #[msg("permission account names a different account")]
    PermissionWrongAccount,
    #[msg("permission account is not private")]
    PermissionNotPrivate,
    #[msg("permission member bytes are not a whole number of entries")]
    PermissionLayout,
    #[msg("permission account lists a member")]
    PermissionHasMembers,
    #[msg("creator cannot submit a guess")]
    CreatorCannotPlay,
    #[msg("attempt list is full")]
    AttemptsFull,
    #[msg("signer already attempted")]
    AlreadyAttempted,
    #[msg("session has no winner")]
    NoWinner,
    #[msg("creator cannot be the winner")]
    CreatorWinner,
    #[msg("answer is not sealed")]
    NotSealed,
    #[msg("session is not settled")]
    SessionNotSettled,
    #[msg("answer bytes are still present")]
    SensitiveResidue,
    #[msg("undelegation failed")]
    UndelegateFailed,
    #[msg("instruction must be called at transaction level, not by another program")]
    NestedInvocation,
    #[msg("instructions account is not the instructions sysvar")]
    WrongInstructionsSysvar,
    #[msg("instructions sysvar could not be read")]
    InstructionsSysvarUnreadable,
    #[msg("instruction must be the only instruction in its transaction")]
    NotSoleInstruction,
    #[msg("only SetComputeUnitLimit and SetComputeUnitPrice may accompany this instruction")]
    ComputeBudgetInstructionNotAllowed,
    #[msg("challenge is not active")]
    NotActive,
    #[msg("challenge is not settled")]
    NotSettled,
    #[msg("deadline has not passed")]
    NotExpired,
    #[msg("signer is not the stored winner")]
    BadWinner,
    #[msg("destination token account is not allowed")]
    BadDestination,
    #[msg("session does not match the challenge")]
    SessionMismatch,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_layout_offsets_match_the_approved_account_model() {
        assert_eq!(SESSION_SPACE, 627);
        assert_eq!(STATUS_OFFSET, 8 + 8 + 32);
        assert_eq!(ANSWER_OFFSET, STATUS_OFFSET + 1 + 32);
        assert_eq!(ANSWER_END, ANSWER_OFFSET + 32);
    }

    #[test]
    fn challenge_space_matches_option_b_borsh_length() {
        assert_eq!(challenge_space(0), 231);
        assert_eq!(challenge_space(12), 243);
        assert_eq!(challenge_space(128), 359);
        assert_eq!(8 + Challenge::INIT_SPACE, 359);
    }

    #[test]
    fn zero_mask_is_branchless() {
        assert_eq!(zero_mask(0), 0xff);
        assert_eq!(zero_mask(1), 0x00);
        assert_eq!(zero_mask(255), 0x00);
    }
}
