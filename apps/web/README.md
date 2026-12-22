# ClueRaid Web

Production Next.js app for ClueRaid. This directory is the Vercel project root.

The client connects a Solana wallet on Devnet, reads the verified game program, and sends confidential guesses to the MagicBlock TEE. Demo fixtures stay separate from on-chain records.

## Requirements

- Node.js 20+
- npm (`package-lock.json`)
- A Devnet wallet with SOL for fees
- For create: an associated token account holding the prize mint

## Setup

```bash
cp .env.example .env.local
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Local development server |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript strict check |
| `npm test` | Client unit tests and live Devnet decode |

## Configuration

See `.env.example` and `.env.production`. The app is Devnet only.

Public reads use program `Fwb7CgKHFRRFgbSn9ZYRvgb3J2yc9tnq1M69B7WmhMM2` and layout `option-b-challenge-v1`. Those values are the defaults when env vars are unset. TEE writes use `https://devnet-tee.magicblock.app` and never fall back to the public Devnet RPC.

## Vercel

1. Set the Vercel Root Directory to `apps/web`.
2. Use `npm ci` and `npm run build`.
3. Copy the `NEXT_PUBLIC_*` values from `.env.production` into the Vercel project.
4. Deploy. Redeploy after any public env change.

## Routes

| Route | Purpose |
| --- | --- |
| `/` | Landing page |
| `/challenges` | Devnet catalog plus separate demo fixtures |
| `/challenges/[id]` | Play page, TEE guess form, and settlement panel |
| `/create` | Creator flow. Funding is L1. Permission and seal go to the TEE |
| `/create/rules` | Creator guidance |
| `/api/actions/challenges/[id]` | View-only Solana Action. Guesses are rejected |

## Boundaries

Wallet SDKs stay in wallet and Solana client modules. Presentational cards and forms talk to repositories and ports.

Guesses and creator secrets are not written to the URL, logs, or browser storage. The wallet plugin may persist only the selected wallet account key.

A confirmed claim means L1 paid `Challenge.winner`. It does not cryptographically attest TEE execution. The upgrade authority is still active.

See the root `README.md` for the product pitch, deploy steps, and repository layout.
