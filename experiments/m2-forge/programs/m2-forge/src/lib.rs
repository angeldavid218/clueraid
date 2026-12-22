//! M2 probe. Prove that creating and delegating Session in one instruction
//! closes the L1 forge from Phase 0.6.
//!
//! The instructions named `experimental_*` are stubs. They are not gameplay.
//! Each one writes a winner or a probe flag only if its gate fails open.
//! A confirmed call to any of them is a failed milestone.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{create_account, CreateAccount};
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};
use ephemeral_rollups_sdk::anchor::delegate;
use ephemeral_rollups_sdk::cpi::DelegateConfig;

declare_id!("GQkqkJcNqLsLBBDSUXVwTpzHQPxMhtmUNNBRuP9tCbUT");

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
pub const DEFAULT_VALIDATOR: Pubkey = pubkey!("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
pub const MAGIC_CONTEXT_ID: Pubkey = pubkey!("MagicContext1111111111111111111111111111111");
pub const MAGIC_PROGRAM_ID: Pubkey = pubkey!("Magic11111111111111111111111111111111111111");
pub const DELEGATION_PROGRAM_ID: Pubkey = pubkey!("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");

#[program]
pub mod m2_forge {
    use super::*;

    pub fn initialize_and_delegate(
        ctx: Context<InitializeAndDelegate>,
        challenge_id: u64,
        expires_at: i64,
        prize_amount: u64,
        clue_uri: Vec<u8>,
    ) -> Result<()> {
        // The constant is the identity that is delegated to. The client account
        // has to match it. None, the API default, and any other key are rejected
        // before a session exists.
        let presented = ctx.accounts.validator.key();
        require!(presented == TEE_VALIDATOR, M2Error::WrongValidator);
        require!(presented != DEFAULT_VALIDATOR, M2Error::WrongValidator);
        require!(presented != Pubkey::default(), M2Error::WrongValidator);
        require!(prize_amount > 0, M2Error::ZeroAmount);
        require!(clue_uri.len() <= 128, M2Error::ClueTooLong);
        let now = Clock::get()?.unix_timestamp;
        require!(expires_at > now, M2Error::DeadlineNotFuture);
        require!(
            ctx.accounts.creator_token.amount >= prize_amount,
            M2Error::InsufficientFunds
        );
        require!(
            ctx.accounts.owner_program.key() == id(),
            M2Error::BadDelegationAccount
        );
        require!(
            ctx.accounts.delegation_program.key() == DELEGATION_PROGRAM_ID,
            M2Error::BadDelegationAccount
        );

        let id_bytes = challenge_id.to_le_bytes();
        let (session_pda, session_bump) =
            Pubkey::find_program_address(&[SESSION_SEED, id_bytes.as_ref()], &id());
        require!(
            session_pda == ctx.accounts.session.key(),
            M2Error::SessionPda
        );
        require!(session_bump == ctx.bumps.session, M2Error::SessionPda);
        require!(
            *ctx.accounts.session.owner == ctx.accounts.system_program.key(),
            M2Error::SessionNotFresh
        );
        require!(
            ctx.accounts.session.data_is_empty(),
            M2Error::SessionNotFresh
        );
        require!(ctx.accounts.session.lamports() == 0, M2Error::SessionNotFresh);

        let (buffer_pda, _) = Pubkey::find_program_address(
            &[b"buffer", ctx.accounts.session.key().as_ref()],
            &id(),
        );
        require!(
            buffer_pda == ctx.accounts.buffer_session.key(),
            M2Error::BadDelegationAccount
        );
        let (record_pda, _) = Pubkey::find_program_address(
            &[b"delegation", ctx.accounts.session.key().as_ref()],
            &DELEGATION_PROGRAM_ID,
        );
        require!(
            record_pda == ctx.accounts.delegation_record_session.key(),
            M2Error::BadDelegationAccount
        );
        let (metadata_pda, _) = Pubkey::find_program_address(
            &[b"delegation-metadata", ctx.accounts.session.key().as_ref()],
            &DELEGATION_PROGRAM_ID,
        );
        require!(
            metadata_pda == ctx.accounts.delegation_metadata_session.key(),
            M2Error::BadDelegationAccount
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
        challenge.context_probe = 0;

        let rent = Rent::get()?.minimum_balance(SESSION_SPACE as usize);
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
            rent,
            SESSION_SPACE,
            &id(),
        )?;
        require!(ctx.accounts.session.owner == &id(), M2Error::SessionOwner);
        require!(
            ctx.accounts.session.data_len() == SESSION_SPACE as usize,
            M2Error::SessionSize
        );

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

    /// Experimental stub. Not gameplay. Writes a winner only when Session is
    /// owned by this program. A delegated session fails Anchor's owner check
    /// before this body runs. This instruction does not load MagicContext.
    pub fn experimental_seal_answer(
        ctx: Context<ExperimentalOwnerGate>,
        _challenge_id: u64,
    ) -> Result<()> {
        ctx.accounts.session.answer = [0x11; 32];
        ctx.accounts.session.status = SETTLED;
        ctx.accounts.challenge.winner = ctx.accounts.payer.key();
        ctx.accounts.challenge.status = SETTLED;
        Ok(())
    }

    /// Experimental stub. Not gameplay. Same owner gate as seal, with a
    /// different canary write.
    pub fn experimental_submit_guess(
        ctx: Context<ExperimentalOwnerGate>,
        _challenge_id: u64,
    ) -> Result<()> {
        ctx.accounts.session.winner = ctx.accounts.payer.key();
        ctx.accounts.session.status = SETTLED;
        ctx.accounts.challenge.winner = ctx.accounts.payer.key();
        ctx.accounts.challenge.status = SETTLED;
        Ok(())
    }

    /// Experimental stub. Not gameplay. Same owner gate as seal.
    pub fn experimental_sanitize(
        ctx: Context<ExperimentalOwnerGate>,
        _challenge_id: u64,
    ) -> Result<()> {
        ctx.accounts.session.answer = [0; 32];
        ctx.accounts.session.status = SETTLED;
        ctx.accounts.challenge.winner = ctx.accounts.payer.key();
        ctx.accounts.challenge.status = SETTLED;
        Ok(())
    }

    /// Copies a winner only from a program-owned settled session. A delegated
    /// session fails the owner check before this body runs. No MagicContext.
    pub fn finalize(ctx: Context<ExperimentalOwnerGate>, _challenge_id: u64) -> Result<()> {
        require!(ctx.accounts.session.status == SETTLED, M2Error::SessionNotSettled);
        require!(
            ctx.accounts.session.winner != Pubkey::default(),
            M2Error::NoWinner
        );
        require!(
            ctx.accounts.session.winner != ctx.accounts.challenge.creator,
            M2Error::CreatorWinner
        );
        require!(
            ctx.accounts.session.answer == [0; 32],
            M2Error::SensitiveResidue
        );
        ctx.accounts.challenge.winner = ctx.accounts.session.winner;
        ctx.accounts.challenge.status = SETTLED;
        Ok(())
    }

    /// Experimental stub. Not gameplay. Does not load Session. Sets
    /// `context_probe` only when the MagicContext account is present and owned
    /// by the Magic program. That is a different check from Session's owner.
    pub fn experimental_magic_context_probe(
        ctx: Context<MagicContextProbe>,
        _challenge_id: u64,
    ) -> Result<()> {
        require!(
            ctx.accounts.magic_context.key() == MAGIC_CONTEXT_ID,
            M2Error::WrongMagicContext
        );
        require!(
            ctx.accounts.magic_context.owner == &MAGIC_PROGRAM_ID,
            M2Error::MagicContextRejected
        );
        ctx.accounts.challenge.context_probe = 1;
        Ok(())
    }

    pub fn refund(ctx: Context<Refund>, challenge_id: u64) -> Result<()> {
        let status = ctx.accounts.challenge.status;
        if status == REFUNDED {
            return err!(M2Error::AlreadyRefunded);
        }
        require!(status == ACTIVE, M2Error::NotActive);
        let now = Clock::get()?.unix_timestamp;
        require!(
            now >= ctx.accounts.challenge.expires_at,
            M2Error::NotExpired
        );
        let amount = ctx.accounts.challenge.prize_amount;
        require!(
            ctx.accounts.vault.amount >= amount,
            M2Error::InsufficientFunds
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
        constraint = creator_token.mint == mint.key() @ M2Error::VaultMismatch,
        constraint = creator_token.owner == creator.key() @ M2Error::VaultMismatch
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
#[instruction(challenge_id: u64)]
pub struct ExperimentalOwnerGate<'info> {
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [CHALLENGE_SEED, &challenge_id.to_le_bytes()],
        bump = challenge.bump
    )]
    pub challenge: Account<'info, Challenge>,
    #[account(
        mut,
        seeds = [SESSION_SEED, &challenge_id.to_le_bytes()],
        bump
    )]
    pub session: Account<'info, Session>,
}

#[derive(Accounts)]
#[instruction(challenge_id: u64)]
pub struct MagicContextProbe<'info> {
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [CHALLENGE_SEED, &challenge_id.to_le_bytes()],
        bump = challenge.bump
    )]
    pub challenge: Account<'info, Challenge>,
    /// CHECK: the handler requires this exact address and the Magic program as owner.
    /// Session is intentionally absent.
    pub magic_context: UncheckedAccount<'info>,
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
        constraint = vault.key() == challenge.vault @ M2Error::VaultMismatch,
        constraint = vault.owner == vault_authority.key() @ M2Error::VaultMismatch,
        constraint = vault.mint == challenge.mint @ M2Error::VaultMismatch,
        constraint = vault.delegate.is_none() @ M2Error::VaultMismatch
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        constraint = destination.key() != challenge.vault @ M2Error::VaultMismatch,
        constraint = destination.mint == challenge.mint @ M2Error::BadDestination,
        constraint = destination.owner == challenge.creator @ M2Error::BadDestination
    )]
    pub destination: Account<'info, TokenAccount>,
    #[account(constraint = mint.key() == challenge.mint @ M2Error::VaultMismatch)]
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
    pub context_probe: u8,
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
pub enum M2Error {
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
    #[msg("magic context address is wrong")]
    WrongMagicContext,
    #[msg("magic context is not owned by the magic program")]
    MagicContextRejected,
    #[msg("session is not settled")]
    SessionNotSettled,
    #[msg("session has no winner")]
    NoWinner,
    #[msg("creator cannot be the winner")]
    CreatorWinner,
    #[msg("answer bytes are still present")]
    SensitiveResidue,
}
