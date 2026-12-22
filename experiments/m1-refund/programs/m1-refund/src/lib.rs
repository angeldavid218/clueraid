//! M1 probe. Refund a program-owned SPL vault while the session account
//! stays delegated. This is not the ClueRaid game. It does not seal an
//! answer, accept a guess, or claim a prize.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{create_account, CreateAccount};
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};
use ephemeral_rollups_sdk::anchor::delegate;
use ephemeral_rollups_sdk::cpi::DelegateConfig;

declare_id!("Fn8tmrH5Um6ENddFzu2TRMCQdGadvARB5CHC8Djwwuqz");

pub const CHALLENGE_SEED: &[u8] = b"challenge";
pub const SESSION_SEED: &[u8] = b"session";
pub const VAULT_SEED: &[u8] = b"vault";

pub const ACTIVE: u8 = 1;
pub const SETTLED: u8 = 2;
pub const OPEN: u8 = 0;
pub const REFUNDED: u8 = 4;

/// 8-byte discriminator plus the fixed session fields.
pub const SESSION_SPACE: u64 = 8 + 8 + 32 + 1 + 32 + 32 + (32 * 16) + 1 + 1;

pub const TEE_VALIDATOR: Pubkey = pubkey!("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");

#[program]
pub mod m1_refund {
    use super::*;

    pub fn initialize_and_delegate(
        ctx: Context<InitializeAndDelegate>,
        challenge_id: u64,
        expires_at: i64,
        prize_amount: u64,
        clue_uri: Vec<u8>,
    ) -> Result<()> {
        require!(prize_amount > 0, M1Error::ZeroAmount);
        require!(clue_uri.len() <= 128, M1Error::ClueTooLong);
        require!(
            ctx.accounts.validator.key() == TEE_VALIDATOR,
            M1Error::WrongValidator
        );
        let now = Clock::get()?.unix_timestamp;
        require!(expires_at > now, M1Error::DeadlineNotFuture);
        require!(
            ctx.accounts.creator_token.amount >= prize_amount,
            M1Error::InsufficientFunds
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
        challenge.rollback = 0;
        challenge.bump = ctx.bumps.challenge;

        let id_bytes = challenge_id.to_le_bytes();
        let session_bump = ctx.bumps.session;
        let bump_seed = [session_bump];
        let rent = Rent::get()?.minimum_balance(SESSION_SPACE as usize);
        create_account(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.key(),
                CreateAccount {
                    from: ctx.accounts.creator.to_account_info(),
                    to: ctx.accounts.session.to_account_info(),
                },
                &[&[SESSION_SEED, id_bytes.as_ref(), bump_seed.as_ref()]],
            ),
            rent,
            SESSION_SPACE,
            &id(),
        )?;

        let session_state = Session {
            challenge_id,
            creator: ctx.accounts.creator.key(),
            status: OPEN,
            winner: Pubkey::default(),
            answer: [0; 32],
            attempts: [Pubkey::default(); 16],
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

    pub fn refund(ctx: Context<Refund>, challenge_id: u64) -> Result<()> {
        let status = ctx.accounts.challenge.status;
        if status == REFUNDED {
            return err!(M1Error::AlreadyRefunded);
        }
        require!(status == ACTIVE, M1Error::NotActive);
        let now = Clock::get()?.unix_timestamp;
        require!(
            now >= ctx.accounts.challenge.expires_at,
            M1Error::NotExpired
        );
        let amount = ctx.accounts.challenge.prize_amount;
        require!(
            ctx.accounts.vault.amount >= amount,
            M1Error::InsufficientFunds
        );
        ctx.accounts.challenge.status = REFUNDED;

        let id_bytes = challenge_id.to_le_bytes();
        let bump = [ctx.bumps.vault_authority];
        let seeds = [VAULT_SEED, id_bytes.as_ref(), bump.as_ref()];
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.destination.to_account_info(),
                    authority: ctx.accounts.vault_authority.to_account_info(),
                },
                &[&seeds],
            ),
            amount,
            ctx.accounts.mint.decimals,
        )?;
        Ok(())
    }

    /// Accepts a winner only while the challenge is still active.
    /// After a refund the status check fails before the session is read,
    /// including when that session is still owned by the delegation program.
    /// This instruction does not move tokens.
    pub fn finalize(ctx: Context<Finalize>, challenge_id: u64) -> Result<()> {
        let status = ctx.accounts.challenge.status;
        if status == REFUNDED {
            return err!(M1Error::AlreadyRefunded);
        }
        require!(status == ACTIVE, M1Error::NotActive);
        require!(
            ctx.accounts.challenge.session == ctx.accounts.session.key(),
            M1Error::SessionMismatch
        );
        require!(
            ctx.accounts.session.owner == &id(),
            M1Error::SessionNotOwned
        );
        let mut raw: &[u8] = &ctx.accounts.session.try_borrow_data()?;
        let session = Session::try_deserialize(&mut raw)?;
        require!(session.challenge_id == challenge_id, M1Error::SessionMismatch);
        require!(session.status == SETTLED, M1Error::SessionNotSettled);
        require!(session.answer == [0; 32], M1Error::SensitiveResidue);
        require!(session.winner != Pubkey::default(), M1Error::NoWinner);
        require!(
            session.winner != ctx.accounts.challenge.creator,
            M1Error::CreatorWinner
        );
        ctx.accounts.challenge.winner = session.winner;
        ctx.accounts.challenge.status = SETTLED;
        Ok(())
    }
}

#[delegate]
#[derive(Accounts)]
#[instruction(challenge_id: u64)]
pub struct InitializeAndDelegate<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(
        init,
        payer = creator,
        space = 8 + Challenge::INIT_SPACE,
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
        constraint = creator_token.mint == mint.key() @ M1Error::VaultMismatch,
        constraint = creator_token.owner == creator.key() @ M1Error::VaultMismatch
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
    /// CHECK: must be the public TEE identity. Checked in the handler.
    pub validator: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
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
    /// CHECK: PDA signer for the vault. Never delegated.
    #[account(seeds = [VAULT_SEED, &challenge_id.to_le_bytes()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(
        mut,
        constraint = vault.key() == challenge.vault @ M1Error::VaultMismatch,
        constraint = vault.owner == vault_authority.key() @ M1Error::VaultMismatch,
        constraint = vault.mint == challenge.mint @ M1Error::VaultMismatch,
        constraint = vault.delegate.is_none() @ M1Error::VaultMismatch
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        constraint = destination.key() != challenge.vault @ M1Error::VaultMismatch,
        constraint = destination.mint == challenge.mint @ M1Error::BadDestination,
        constraint = destination.owner == challenge.creator @ M1Error::BadDestination
    )]
    pub destination: Account<'info, TokenAccount>,
    #[account(constraint = mint.key() == challenge.mint @ M1Error::VaultMismatch)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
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
    /// CHECK: may still be owned by the delegation program. Status is checked first.
    #[account(seeds = [SESSION_SEED, &challenge_id.to_le_bytes()], bump)]
    pub session: UncheckedAccount<'info>,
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
    pub attempts: [Pubkey; 16],
    pub attempt_count: u8,
    pub bump: u8,
}

#[error_code]
pub enum M1Error {
    #[msg("prize amount must be positive")]
    ZeroAmount,
    #[msg("clue uri longer than 128 bytes")]
    ClueTooLong,
    #[msg("validator is not the public tee")]
    WrongValidator,
    #[msg("deadline must be in the future")]
    DeadlineNotFuture,
    #[msg("insufficient token balance")]
    InsufficientFunds,
    #[msg("deadline has not passed")]
    NotExpired,
    #[msg("challenge is not active")]
    NotActive,
    #[msg("challenge is already refunded")]
    AlreadyRefunded,
    #[msg("vault does not belong to this challenge")]
    VaultMismatch,
    #[msg("destination is not the creator token account")]
    BadDestination,
    #[msg("session does not match the challenge")]
    SessionMismatch,
    #[msg("session is not owned by this program")]
    SessionNotOwned,
    #[msg("session is not settled")]
    SessionNotSettled,
    #[msg("answer bytes are still present")]
    SensitiveResidue,
    #[msg("session has no winner")]
    NoWinner,
    #[msg("creator cannot be the winner")]
    CreatorWinner,
}
