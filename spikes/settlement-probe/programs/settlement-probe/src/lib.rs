//! Isolated probe for sanitized commit and L1 prize settlement.
//! This is not the ClueRaid game program. The vault is an SPL token account
//! and is never delegated.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};
use anchor_spl::token::{self, Token, TokenAccount, Transfer as TokenTransfer};
use ephemeral_rollups_sdk::{
    access_control::{
        instructions::{CreateEphemeralPermissionCpi, UpdateEphemeralPermissionCpi},
        structs::{EphemeralMembersArgs, EphemeralPermission, Member, PERMISSION_SEED},
    },
    anchor::{commit, delegate},
    consts::{MAGIC_ACCOUNT_VAULT_ID, MAGIC_PROGRAM_ID, PERMISSION_PROGRAM_ID},
    cpi::{undelegate_account, DelegateConfig},
    ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder},
};

declare_id!("5vQn3bR23quDNR2SPnkA2wSFiSPmiBp4VGgSxAzJsCJC");

pub const RESULT_SEED: &[u8] = b"result";
pub const VAULT_CONFIG_SEED: &[u8] = b"vault-config";
pub const VAULT_SEED: &[u8] = b"vault";

pub const OPEN: u8 = 0;
pub const SETTLED: u8 = 1;
pub const CLAIMED: u8 = 2;
pub const REFUNDED: u8 = 3;
pub const ORIGIN_UNDELEGATED: u8 = 1;

/// Byte offsets into the full account image, including the 8-byte discriminator.
const STATUS_OFFSET: usize = 56;
const ANSWER_OFFSET: usize = 89;
const SECRET_END: usize = 185;
const ACCOUNT_LEN: usize = 187;

#[program]
pub mod settlement_probe {
    use super::*;

    pub fn initialize(
        ctx: Context<Initialize>,
        challenge_id: u64,
        expires_at: i64,
        amount: u64,
    ) -> Result<()> {
        require!(amount > 0, ProbeError::ZeroAmount);
        require!(ctx.accounts.vault.amount >= amount, ProbeError::VaultShort);

        transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                Transfer {
                    from: ctx.accounts.creator.to_account_info(),
                    to: ctx.accounts.result.to_account_info(),
                },
            ),
            ephemeral_rollups_sdk::magic_accounts::rent(EphemeralPermission::size_of(1) as u32),
        )?;

        let result = &mut ctx.accounts.result;
        result.challenge_id = challenge_id;
        result.creator = ctx.accounts.creator.key();
        result.expires_at = expires_at;
        result.status = OPEN;
        result.winner = Pubkey::default();
        result.answer = [0; 32];
        result.guess_a = [0; 32];
        result.guess_b = [0; 32];
        result.origin = 0;
        result.bump = ctx.bumps.result;

        let config = &mut ctx.accounts.vault_config;
        config.challenge_id = challenge_id;
        config.result = result.key();
        config.vault = ctx.accounts.vault.key();
        config.mint = ctx.accounts.vault.mint;
        config.creator = ctx.accounts.creator.key();
        config.amount = amount;
        Ok(())
    }

    pub fn delegate(ctx: Context<DelegateResult>, challenge_id: u64) -> Result<()> {
        if ctx.accounts.result.owner != &ephemeral_rollups_sdk::id() {
            let validator = ctx.accounts.validator.as_ref();
            ctx.accounts.delegate_result(
                &ctx.accounts.creator,
                &[RESULT_SEED, &challenge_id.to_le_bytes()],
                DelegateConfig {
                    commit_frequency_ms: 0,
                    validator: validator.map(|account| account.key()),
                },
            )?;
        }
        Ok(())
    }

    pub fn init_permission(ctx: Context<PermissionContext>, is_private: bool) -> Result<()> {
        if ctx.accounts.permission.lamports() > 0 {
            return Ok(());
        }
        let id_bytes = ctx.accounts.result.challenge_id.to_le_bytes();
        let bump = [ctx.accounts.result.bump];
        let signers: [&[u8]; 3] = [RESULT_SEED, &id_bytes, &bump];
        CreateEphemeralPermissionCpi {
            payer: ctx.accounts.result.to_account_info(),
            permissioned_account: ctx.accounts.result.to_account_info(),
            permission: ctx.accounts.permission.to_account_info(),
            vault: ctx.accounts.magic_vault.to_account_info(),
            magic_program: ctx.accounts.magic_program.to_account_info(),
            permission_program: ctx.accounts.permission_program.to_account_info(),
            args: EphemeralMembersArgs {
                is_private,
                members: vec![],
            },
        }
        .invoke_signed(&[&signers])?;
        Ok(())
    }

    pub fn set_access(
        ctx: Context<PermissionContext>,
        is_private: bool,
        members: Vec<Member>,
    ) -> Result<()> {
        let id_bytes = ctx.accounts.result.challenge_id.to_le_bytes();
        let bump = [ctx.accounts.result.bump];
        let signers: [&[u8]; 3] = [RESULT_SEED, &id_bytes, &bump];
        UpdateEphemeralPermissionCpi {
            payer: ctx.accounts.result.to_account_info(),
            permissioned_account: ctx.accounts.result.to_account_info(),
            permission: ctx.accounts.permission.to_account_info(),
            vault: ctx.accounts.magic_vault.to_account_info(),
            magic_program: ctx.accounts.magic_program.to_account_info(),
            permission_program: ctx.accounts.permission_program.to_account_info(),
            authority: ctx.accounts.result.to_account_info(),
            authority_is_signer: false,
            args: EphemeralMembersArgs { is_private, members },
        }
        .invoke_signed(&[&signers])?;
        Ok(())
    }

    /// Creator writes the answer after the account is private. The bytes are not logged.
    pub fn seal_answer(ctx: Context<CreatorWrite>, answer: [u8; 32]) -> Result<()> {
        let result = &mut ctx.accounts.result;
        require!(result.status == OPEN, ProbeError::NotOpen);
        require!(result.origin == 0, ProbeError::BadOrigin);
        require!(result.answer == [0; 32], ProbeError::AnswerAlreadySet);
        require!(answer != [0; 32], ProbeError::ZeroGuess);
        result.answer = answer;
        Ok(())
    }

    /// Stores a guess and records the first correct player. The guess is not logged.
    pub fn submit_guess(ctx: Context<PlayerGuess>, guess: [u8; 32]) -> Result<()> {
        let result = &mut ctx.accounts.result;
        require!(result.status == OPEN, ProbeError::NotOpen);
        require!(result.origin == 0, ProbeError::BadOrigin);
        require!(guess != [0; 32], ProbeError::ZeroGuess);
        if result.guess_a == [0; 32] {
            result.guess_a = guess;
        } else if result.guess_b == [0; 32] {
            result.guess_b = guess;
        } else {
            return err!(ProbeError::GuessSlotsFull);
        }
        if result.winner == Pubkey::default() && guess == result.answer {
            result.winner = ctx.accounts.player.key();
        }
        Ok(())
    }

    /// Zeros the answer and guesses, then marks the challenge settled.
    /// Does not schedule a commit.
    pub fn sanitize(ctx: Context<MutateResult>) -> Result<()> {
        sanitize_state(&mut ctx.accounts.result)?;
        Ok(())
    }

    /// Same-instruction mutation plus commit. Anchor writes account bytes after
    /// the handler returns, so this path is the atomicity test, not the safe path.
    pub fn sanitize_and_undelegate(ctx: Context<CommitResult>) -> Result<()> {
        sanitize_state(&mut ctx.accounts.result)?;
        schedule_undelegate(&ctx)?;
        Ok(())
    }

    /// Schedules commit and undelegation of the bytes already stored on the account.
    pub fn undelegate(ctx: Context<CommitResult>) -> Result<()> {
        {
            let account = ctx.accounts.result.to_account_info();
            let data = account.try_borrow_data()?;
            require!(data.len() == ACCOUNT_LEN, ProbeError::ShortAccount);
            require!(data[STATUS_OFFSET] == SETTLED, ProbeError::NotSettled);
            require!(
                data[ANSWER_OFFSET..SECRET_END].iter().all(|byte| *byte == 0),
                ProbeError::NotSanitized
            );
        }
        schedule_undelegate(&ctx)?;
        Ok(())
    }

    /// Copies the delegation buffer and leaves those bytes unchanged.
    /// A follow-up write was rejected by the delegation program with
    /// `InvalidAccountDataAfterCPI` (custom error 0x7).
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
        .map_err(|_| error!(ProbeError::Undelegate))?;
        Ok(())
    }

    pub fn claim(ctx: Context<SettlePrize>, challenge_id: u64) -> Result<()> {
        require!(ctx.accounts.result.status == SETTLED, ProbeError::NotSettled);
        require!(
            ctx.accounts.result.winner == ctx.accounts.winner.key(),
            ProbeError::BadWinner
        );
        require!(
            ctx.accounts.result.answer == [0; 32],
            ProbeError::SensitiveResidue
        );
        require!(
            ctx.accounts.result.guess_a == [0; 32],
            ProbeError::SensitiveResidue
        );
        require!(
            ctx.accounts.result.guess_b == [0; 32],
            ProbeError::SensitiveResidue
        );
        ctx.accounts.result.status = CLAIMED;
        move_prize(&ctx, challenge_id)?;
        Ok(())
    }

    pub fn refund(ctx: Context<SettlePrize>, challenge_id: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(now >= ctx.accounts.result.expires_at, ProbeError::NotExpired);
        require!(ctx.accounts.result.status == OPEN, ProbeError::NotRefundable);
        require!(
            ctx.accounts.destination.owner == ctx.accounts.result.creator,
            ProbeError::BadWinner
        );
        ctx.accounts.result.status = REFUNDED;
        move_prize(&ctx, challenge_id)?;
        Ok(())
    }
}

fn sanitize_state(result: &mut Account<ResultAccount>) -> Result<()> {
    require!(result.status == OPEN, ProbeError::NotOpen);
    require!(result.origin == 0, ProbeError::BadOrigin);
    require!(result.winner != Pubkey::default(), ProbeError::NoWinner);
    require!(result.answer != [0; 32], ProbeError::NotSanitized);
    result.answer = [0; 32];
    result.guess_a = [0; 32];
    result.guess_b = [0; 32];
    result.status = SETTLED;
    Ok(())
}

fn schedule_undelegate(ctx: &Context<CommitResult>) -> Result<()> {
    MagicIntentBundleBuilder::new(
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit_and_undelegate(&[ctx.accounts.result.to_account_info()])
    .build_and_invoke()
    .map_err(|_| error!(ProbeError::Undelegate))?;
    Ok(())
}

fn move_prize(ctx: &Context<SettlePrize>, challenge_id: u64) -> Result<()> {
    let bump = ctx.bumps.vault_authority;
    let seeds = [VAULT_SEED, &challenge_id.to_le_bytes(), &[bump]];
    token::transfer(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TokenTransfer {
                from: ctx.accounts.vault.to_account_info(),
                to: ctx.accounts.destination.to_account_info(),
                authority: ctx.accounts.vault_authority.to_account_info(),
            },
            &[&seeds],
        ),
        ctx.accounts.vault_config.amount,
    )?;
    Ok(())
}

#[derive(Accounts)]
#[instruction(challenge_id: u64)]
pub struct Initialize<'info> {
    #[account(
        init,
        payer = creator,
        space = 8 + ResultAccount::INIT_SPACE,
        seeds = [RESULT_SEED, &challenge_id.to_le_bytes()],
        bump
    )]
    pub result: Account<'info, ResultAccount>,
    #[account(
        init,
        payer = creator,
        space = 8 + VaultConfig::INIT_SPACE,
        seeds = [VAULT_CONFIG_SEED, &challenge_id.to_le_bytes()],
        bump
    )]
    pub vault_config: Account<'info, VaultConfig>,
    #[account(
        constraint = vault.owner == vault_authority.key() @ ProbeError::VaultMismatch,
        constraint = vault.delegate.is_none() @ ProbeError::VaultMismatch
    )]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: PDA that owns the vault. It is not created and is never delegated.
    #[account(seeds = [VAULT_SEED, &challenge_id.to_le_bytes()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub creator: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
#[instruction(challenge_id: u64)]
pub struct DelegateResult<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    /// CHECK: delegation program takes ownership.
    #[account(
        mut,
        del,
        seeds = [RESULT_SEED, &challenge_id.to_le_bytes()],
        bump
    )]
    pub result: UncheckedAccount<'info>,
    /// CHECK: validator identity passed to the delegation program.
    pub validator: Option<UncheckedAccount<'info>>,
}

#[derive(Accounts)]
pub struct PermissionContext<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(
        mut,
        seeds = [RESULT_SEED, &result.challenge_id.to_le_bytes()],
        bump = result.bump,
        has_one = creator
    )]
    pub result: Account<'info, ResultAccount>,
    /// CHECK: permission PDA created on the rollup.
    #[account(
        mut,
        seeds = [PERMISSION_SEED, result.key().as_ref()],
        bump,
        seeds::program = PERMISSION_PROGRAM_ID
    )]
    pub permission: UncheckedAccount<'info>,
    /// CHECK: permission program.
    #[account(address = PERMISSION_PROGRAM_ID)]
    pub permission_program: UncheckedAccount<'info>,
    /// CHECK: Magic account vault that receives ephemeral rent.
    #[account(mut, address = MAGIC_ACCOUNT_VAULT_ID)]
    pub magic_vault: UncheckedAccount<'info>,
    /// CHECK: Magic program.
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CreatorWrite<'info> {
    pub creator: Signer<'info>,
    #[account(
        mut,
        seeds = [RESULT_SEED, &result.challenge_id.to_le_bytes()],
        bump = result.bump,
        has_one = creator
    )]
    pub result: Account<'info, ResultAccount>,
}

#[derive(Accounts)]
pub struct PlayerGuess<'info> {
    pub player: Signer<'info>,
    #[account(
        mut,
        seeds = [RESULT_SEED, &result.challenge_id.to_le_bytes()],
        bump = result.bump
    )]
    pub result: Account<'info, ResultAccount>,
}

#[derive(Accounts)]
pub struct MutateResult<'info> {
    pub creator: Signer<'info>,
    #[account(
        mut,
        seeds = [RESULT_SEED, &result.challenge_id.to_le_bytes()],
        bump = result.bump,
        has_one = creator
    )]
    pub result: Account<'info, ResultAccount>,
}

#[commit]
#[derive(Accounts)]
pub struct CommitResult<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [RESULT_SEED, &result.challenge_id.to_le_bytes()],
        bump = result.bump
    )]
    pub result: Account<'info, ResultAccount>,
}

#[derive(Accounts)]
pub struct InitializeAfterUndelegation<'info> {
    /// CHECK: account image restored from the delegation buffer.
    #[account(mut)]
    pub base_account: UncheckedAccount<'info>,
    /// CHECK: canonical undelegation buffer. It must be a signer owned by the delegation program.
    #[account(
        seeds = [b"undelegate-buffer", base_account.key().as_ref()],
        bump,
        seeds::program = ephemeral_rollups_sdk::id(),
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
pub struct SettlePrize<'info> {
    pub winner: Signer<'info>,
    #[account(
        mut,
        seeds = [RESULT_SEED, &challenge_id.to_le_bytes()],
        bump = result.bump
    )]
    pub result: Account<'info, ResultAccount>,
    #[account(
        mut,
        seeds = [VAULT_CONFIG_SEED, &challenge_id.to_le_bytes()],
        bump,
        has_one = result,
        has_one = vault,
        has_one = mint,
        has_one = creator
    )]
    pub vault_config: Account<'info, VaultConfig>,
    #[account(
        mut,
        constraint = vault.owner == vault_authority.key() @ ProbeError::VaultMismatch,
        constraint = vault.delegate.is_none() @ ProbeError::VaultMismatch,
        constraint = vault.mint == vault_config.mint @ ProbeError::VaultMismatch
    )]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: PDA signing the token transfer. Never delegated.
    #[account(seeds = [VAULT_SEED, &challenge_id.to_le_bytes()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut, constraint = destination.mint == vault.mint @ ProbeError::VaultMismatch)]
    pub destination: Account<'info, TokenAccount>,
    pub mint: Account<'info, anchor_spl::token::Mint>,
    /// CHECK: stored creator. Refund checks the destination owner against the result.
    pub creator: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[account]
#[derive(InitSpace)]
pub struct ResultAccount {
    pub challenge_id: u64,
    pub creator: Pubkey,
    pub expires_at: i64,
    pub status: u8,
    pub winner: Pubkey,
    pub answer: [u8; 32],
    pub guess_a: [u8; 32],
    pub guess_b: [u8; 32],
    pub origin: u8,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct VaultConfig {
    pub challenge_id: u64,
    pub result: Pubkey,
    pub vault: Pubkey,
    pub mint: Pubkey,
    pub creator: Pubkey,
    pub amount: u64,
}

#[error_code]
pub enum ProbeError {
    #[msg("not open")]
    NotOpen,
    #[msg("not creator")]
    NotCreator,
    #[msg("answer already set")]
    AnswerAlreadySet,
    #[msg("zero guess")]
    ZeroGuess,
    #[msg("guess slots full")]
    GuessSlotsFull,
    #[msg("no winner")]
    NoWinner,
    #[msg("not sanitized")]
    NotSanitized,
    #[msg("bad origin")]
    BadOrigin,
    #[msg("not settled")]
    NotSettled,
    #[msg("bad winner")]
    BadWinner,
    #[msg("not refundable")]
    NotRefundable,
    #[msg("not expired")]
    NotExpired,
    #[msg("sensitive residue")]
    SensitiveResidue,
    #[msg("short account")]
    ShortAccount,
    #[msg("undelegate failed")]
    Undelegate,
    #[msg("zero amount")]
    ZeroAmount,
    #[msg("vault short")]
    VaultShort,
    #[msg("vault mismatch")]
    VaultMismatch,
}
