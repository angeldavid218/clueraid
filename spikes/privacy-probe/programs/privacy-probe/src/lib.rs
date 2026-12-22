//! Isolated confidentiality probe. This is not the ClueRaid game program.
//! It stores one 32-byte secret so a devnet run can see where those bytes appear.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};
use ephemeral_rollups_sdk::{
    access_control::{
        instructions::{CreateEphemeralPermissionCpi, UpdateEphemeralPermissionCpi},
        structs::{
            EphemeralMembersArgs, EphemeralPermission, Member, PERMISSION_SEED,
        },
    },
    anchor::{commit, delegate, ephemeral},
    consts::{MAGIC_ACCOUNT_VAULT_ID, MAGIC_PROGRAM_ID, PERMISSION_PROGRAM_ID},
    cpi::DelegateConfig,
    ephem::MagicIntentBundleBuilder,
};

declare_id!("4cTjMmkrHZTWrwEwxoxuqLSh7SWgNKfnNQHV726fLkee");

pub const PROBE_SEED: &[u8] = b"probe";

#[ephemeral]
#[program]
pub mod privacy_probe {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, probe_id: u64) -> Result<()> {
        transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                Transfer {
                    from: ctx.accounts.authority.to_account_info(),
                    to: ctx.accounts.probe.to_account_info(),
                },
            ),
            ephemeral_rollups_sdk::magic_accounts::rent(EphemeralPermission::size_of(3) as u32),
        )?;

        let probe = &mut ctx.accounts.probe;
        probe.probe_id = probe_id;
        probe.authority = ctx.accounts.authority.key();
        probe.writer = Pubkey::default();
        probe.writes = 0;
        probe.secret = [0; 32];
        Ok(())
    }

    pub fn delegate(ctx: Context<DelegateProbe>, _probe_id: u64) -> Result<()> {
        if ctx.accounts.probe.owner != &ephemeral_rollups_sdk::id() {
            let validator = ctx.accounts.validator.as_ref();
            ctx.accounts.delegate_probe(
                &ctx.accounts.authority,
                &[PROBE_SEED, &_probe_id.to_le_bytes()],
                DelegateConfig {
                    commit_frequency_ms: 0,
                    validator: validator.map(|v| v.key()),
                },
            )?;
        }
        Ok(())
    }

    /// Creates the ER-only permission. Starts from the supplied member list.
    /// The program does not treat membership as a write allow-list; that is
    /// what the probe is measuring.
    pub fn init_permission(
        ctx: Context<PermissionContext>,
        is_private: bool,
        members: Vec<Member>,
    ) -> Result<()> {
        if ctx.accounts.permission.lamports() > 0 {
            return Ok(());
        }
        let signers = [
            PROBE_SEED,
            &ctx.accounts.probe.probe_id.to_le_bytes(),
            &[ctx.bumps.probe],
        ];
        CreateEphemeralPermissionCpi {
            payer: ctx.accounts.probe.to_account_info(),
            permissioned_account: ctx.accounts.probe.to_account_info(),
            permission: ctx.accounts.permission.to_account_info(),
            vault: ctx.accounts.magic_vault.to_account_info(),
            magic_program: ctx.accounts.magic_program.to_account_info(),
            permission_program: ctx.accounts.permission_program.to_account_info(),
            args: EphemeralMembersArgs { is_private, members },
        }
        .invoke_signed(&[&signers])?;
        Ok(())
    }

    pub fn set_access(
        ctx: Context<PermissionContext>,
        is_private: bool,
        members: Vec<Member>,
    ) -> Result<()> {
        let signers = [
            PROBE_SEED,
            &ctx.accounts.probe.probe_id.to_le_bytes(),
            &[ctx.bumps.probe],
        ];
        UpdateEphemeralPermissionCpi {
            payer: ctx.accounts.probe.to_account_info(),
            permissioned_account: ctx.accounts.probe.to_account_info(),
            permission: ctx.accounts.permission.to_account_info(),
            vault: ctx.accounts.magic_vault.to_account_info(),
            magic_program: ctx.accounts.magic_program.to_account_info(),
            permission_program: ctx.accounts.permission_program.to_account_info(),
            authority: ctx.accounts.probe.to_account_info(),
            authority_is_signer: false,
            args: EphemeralMembersArgs { is_private, members },
        }
        .invoke_signed(&[&signers])?;
        Ok(())
    }

    /// Any transaction signer may call this. Permission flags are not checked here.
    pub fn write_secret(ctx: Context<PlayerWrite>, secret: [u8; 32]) -> Result<()> {
        let probe = &mut ctx.accounts.probe;
        probe.secret = secret;
        probe.writer = ctx.accounts.player.key();
        probe.writes = probe.writes.saturating_add(1);
        Ok(())
    }

    /// Returns `Mismatch` when the guess differs. The guess is not logged.
    pub fn check_secret(ctx: Context<PlayerWrite>, guess: [u8; 32]) -> Result<()> {
        require!(ctx.accounts.probe.secret == guess, ProbeError::Mismatch);
        Ok(())
    }

    pub fn commit_result(ctx: Context<CommitProbe>) -> Result<()> {
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit(&[ctx.accounts.probe.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }

    pub fn undelegate(ctx: Context<UndelegateProbe>) -> Result<()> {
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[ctx.accounts.probe.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(probe_id: u64)]
pub struct Initialize<'info> {
    #[account(
        init,
        payer = authority,
        space = 8 + Probe::INIT_SPACE,
        seeds = [PROBE_SEED, &probe_id.to_le_bytes()],
        bump
    )]
    pub probe: Account<'info, Probe>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
#[instruction(probe_id: u64)]
pub struct DelegateProbe<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: delegation program takes ownership.
    #[account(mut, del, seeds = [PROBE_SEED, &probe_id.to_le_bytes()], bump)]
    pub probe: UncheckedAccount<'info>,
    /// CHECK: validator identity passed through to the delegation program.
    pub validator: Option<UncheckedAccount<'info>>,
}

#[derive(Accounts)]
pub struct PermissionContext<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [PROBE_SEED, &probe.probe_id.to_le_bytes()],
        bump,
        has_one = authority
    )]
    pub probe: Account<'info, Probe>,
    /// CHECK: permission PDA, created on the ER.
    #[account(
        mut,
        seeds = [PERMISSION_SEED, probe.key().as_ref()],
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
pub struct PlayerWrite<'info> {
    pub player: Signer<'info>,
    #[account(
        mut,
        seeds = [PROBE_SEED, &probe.probe_id.to_le_bytes()],
        bump
    )]
    pub probe: Account<'info, Probe>,
}

#[commit]
#[derive(Accounts)]
pub struct CommitProbe<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [PROBE_SEED, &probe.probe_id.to_le_bytes()],
        bump
    )]
    pub probe: Account<'info, Probe>,
}

#[commit]
#[derive(Accounts)]
pub struct UndelegateProbe<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [PROBE_SEED, &probe.probe_id.to_le_bytes()],
        bump
    )]
    pub probe: Account<'info, Probe>,
}

#[account]
#[derive(InitSpace)]
pub struct Probe {
    pub probe_id: u64,
    pub authority: Pubkey,
    pub writer: Pubkey,
    pub writes: u64,
    pub secret: [u8; 32],
}

#[error_code]
pub enum ProbeError {
    #[msg("mismatch")]
    Mismatch,
}
