//! M5 fixture. L1 economic race between finalize, claim, and refund.
//!
//! This is not the ClueRaid game and it is not a MagicBlock settlement.
//! `prepare` creates a program-owned Session that was never delegated.
//! `install_returned_session` writes a sanitized image that this program
//! itself invented. `finalize` accepting that image is an L1 state-machine
//! result. It is not evidence that a TEE produced the winner.

use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

declare_id!("HFDCAw9X4o8tGP4BMffXTwzW4fjP9Xvv6hCJBGwyTtP1");

pub const CHALLENGE_SEED: &[u8] = b"challenge";
pub const SESSION_SEED: &[u8] = b"session";
pub const VAULT_SEED: &[u8] = b"vault";

pub const OPEN: u8 = 0;
pub const SESSION_SETTLED: u8 = 1;

pub const ACTIVE: u8 = 1;
pub const SETTLED: u8 = 2;
pub const CLAIMED: u8 = 3;
pub const REFUNDED: u8 = 4;

#[program]
pub mod m5_deadline_race {
    use super::*;

    /// Fixture setup. Creates Challenge, a program-owned Session, and the vault,
    /// then moves `prize_amount` into the vault. The Session is not delegated.
    pub fn prepare(
        ctx: Context<Prepare>,
        challenge_id: u64,
        expires_at: i64,
        prize_amount: u64,
    ) -> Result<()> {
        require!(prize_amount > 0, M5Error::ZeroAmount);
        let now = Clock::get()?.unix_timestamp;
        require!(expires_at > now, M5Error::DeadlineNotFuture);
        require!(
            ctx.accounts.creator_token.amount >= prize_amount,
            M5Error::InsufficientFunds
        );
        let challenge = &mut ctx.accounts.challenge;
        challenge.challenge_id = challenge_id;
        challenge.creator = ctx.accounts.creator.key();
        challenge.mint = ctx.accounts.mint.key();
        challenge.vault = ctx.accounts.vault.key();
        challenge.expires_at = expires_at;
        challenge.prize_amount = prize_amount;
        challenge.status = ACTIVE;
        challenge.winner = Pubkey::default();
        challenge.session = ctx.accounts.session.key();
        challenge.bump = ctx.bumps.challenge;

        let session = &mut ctx.accounts.session;
        session.challenge_id = challenge_id;
        session.creator = ctx.accounts.creator.key();
        session.status = OPEN;
        session.winner = Pubkey::default();
        session.answer = [0; 32];
        session.bump = ctx.bumps.session;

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
        Ok(())
    }

    /// Fixture only. Writes the sanitized image a real undelegation would have
    /// returned. It does not read Challenge, so it can run after a refund.
    /// The winner written here was chosen by the test, not by a TEE.
    pub fn install_returned_session(
        ctx: Context<InstallReturnedSession>,
        challenge_id: u64,
        winner: Pubkey,
    ) -> Result<()> {
        let session = &mut ctx.accounts.session;
        require!(session.challenge_id == challenge_id, M5Error::SessionMismatch);
        require!(session.creator == ctx.accounts.creator.key(), M5Error::SessionMismatch);
        require!(session.status == OPEN, M5Error::SessionAlreadyReturned);
        require!(winner != Pubkey::default(), M5Error::NoWinner);
        require!(winner != session.creator, M5Error::CreatorWinner);
        session.winner = winner;
        session.answer = [0; 32];
        session.status = SESSION_SETTLED;
        Ok(())
    }

    /// Copies the session winner onto Challenge. Moves no tokens.
    /// The deadline is not checked. A sanitized session can still be finalized
    /// after `expires_at`, as long as Challenge is still Active.
    pub fn finalize(ctx: Context<Finalize>, challenge_id: u64) -> Result<()> {
        let challenge = &ctx.accounts.challenge;
        require!(challenge.status == ACTIVE, M5Error::NotActive);
        require!(challenge.challenge_id == challenge_id, M5Error::SessionMismatch);
        require!(challenge.session == ctx.accounts.session.key(), M5Error::SessionMismatch);

        let session = &ctx.accounts.session;
        require!(session.challenge_id == challenge_id, M5Error::SessionMismatch);
        require!(session.creator == challenge.creator, M5Error::SessionMismatch);
        require!(session.status == SESSION_SETTLED, M5Error::SessionNotSettled);
        require!(session.answer == [0; 32], M5Error::SensitiveResidue);
        require!(session.winner != Pubkey::default(), M5Error::NoWinner);
        require!(session.winner != challenge.creator, M5Error::CreatorWinner);

        let winner = session.winner;
        let challenge = &mut ctx.accounts.challenge;
        challenge.winner = winner;
        challenge.status = SETTLED;
        Ok(())
    }

    /// Pays `prize_amount` to the stored winner and marks the challenge Claimed.
    /// Session is not an account of this instruction.
    pub fn claim(ctx: Context<Claim>, challenge_id: u64) -> Result<()> {
        let challenge = &ctx.accounts.challenge;
        require!(challenge.challenge_id == challenge_id, M5Error::SessionMismatch);
        require!(challenge.status == SETTLED, M5Error::NotSettled);
        require!(
            ctx.accounts.winner.key() == challenge.winner,
            M5Error::BadWinner
        );
        let amount = challenge.prize_amount;
        require!(ctx.accounts.vault.amount >= amount, M5Error::InsufficientFunds);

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
        require!(challenge.challenge_id == challenge_id, M5Error::SessionMismatch);
        require!(challenge.status == ACTIVE, M5Error::NotActive);
        let now = Clock::get()?.unix_timestamp;
        require!(now >= challenge.expires_at, M5Error::NotExpired);
        let amount = challenge.prize_amount;
        require!(ctx.accounts.vault.amount >= amount, M5Error::InsufficientFunds);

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

#[derive(Accounts)]
#[instruction(challenge_id: u64)]
pub struct Prepare<'info> {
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
    #[account(
        init,
        payer = creator,
        space = 8 + Session::INIT_SPACE,
        seeds = [SESSION_SEED, &challenge_id.to_le_bytes()],
        bump
    )]
    pub session: Account<'info, Session>,
    /// CHECK: PDA that owns the vault.
    #[account(seeds = [VAULT_SEED, &challenge_id.to_le_bytes()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(
        mut,
        constraint = creator_token.mint == mint.key() @ M5Error::VaultMismatch,
        constraint = creator_token.owner == creator.key() @ M5Error::VaultMismatch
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
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(challenge_id: u64)]
pub struct InstallReturnedSession<'info> {
    pub creator: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, &challenge_id.to_le_bytes()],
        bump = session.bump,
        constraint = session.creator == creator.key() @ M5Error::SessionMismatch
    )]
    pub session: Account<'info, Session>,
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
        bump = session.bump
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
        constraint = vault.key() == challenge.vault @ M5Error::VaultMismatch,
        constraint = vault.owner == vault_authority.key() @ M5Error::VaultMismatch,
        constraint = vault.mint == challenge.mint @ M5Error::VaultMismatch,
        constraint = vault.delegate.is_none() @ M5Error::VaultMismatch
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        constraint = destination.key() != challenge.vault @ M5Error::VaultMismatch,
        constraint = destination.mint == challenge.mint @ M5Error::BadDestination,
        constraint = destination.owner == challenge.winner @ M5Error::BadDestination
    )]
    pub destination: Account<'info, TokenAccount>,
    #[account(constraint = mint.key() == challenge.mint @ M5Error::VaultMismatch)]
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
        constraint = vault.key() == challenge.vault @ M5Error::VaultMismatch,
        constraint = vault.owner == vault_authority.key() @ M5Error::VaultMismatch,
        constraint = vault.mint == challenge.mint @ M5Error::VaultMismatch,
        constraint = vault.delegate.is_none() @ M5Error::VaultMismatch
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        constraint = destination.key() != challenge.vault @ M5Error::VaultMismatch,
        constraint = destination.mint == challenge.mint @ M5Error::BadDestination,
        constraint = destination.owner == challenge.creator @ M5Error::BadDestination
    )]
    pub destination: Account<'info, TokenAccount>,
    #[account(constraint = mint.key() == challenge.mint @ M5Error::VaultMismatch)]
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
    pub status: u8,
    pub winner: Pubkey,
    pub session: Pubkey,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Session {
    pub challenge_id: u64,
    pub creator: Pubkey,
    pub status: u8,
    pub winner: Pubkey,
    pub answer: [u8; 32],
    pub bump: u8,
}

#[error_code]
pub enum M5Error {
    #[msg("prize amount must be positive")]
    ZeroAmount,
    #[msg("deadline must be in the future")]
    DeadlineNotFuture,
    #[msg("insufficient token balance")]
    InsufficientFunds,
    #[msg("creator cannot be the winner")]
    CreatorWinner,
    #[msg("challenge is not active")]
    NotActive,
    #[msg("challenge is not settled")]
    NotSettled,
    #[msg("deadline has not passed")]
    NotExpired,
    #[msg("signer is not the stored winner")]
    BadWinner,
    #[msg("vault does not belong to this challenge")]
    VaultMismatch,
    #[msg("destination token account is not allowed")]
    BadDestination,
    #[msg("session does not match the challenge")]
    SessionMismatch,
    #[msg("session is not settled")]
    SessionNotSettled,
    #[msg("answer bytes are still present")]
    SensitiveResidue,
    #[msg("session has no winner")]
    NoWinner,
    #[msg("session image was already installed")]
    SessionAlreadyReturned,
}
