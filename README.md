# ClueRaid

**Crack the Clues. Claim the Prize.**

ClueRaid is a competitive puzzle raid on Solana. A creator publishes clues, locks a prize in a program-controlled vault, and seals the answer in a private session. Players race to solve the puzzle. The first eligible correct guess wins the vault.

The public chain shows the rules, the prize, and the winner. The answer and losing guesses stay off Solana, inside MagicBlock's Private Ephemeral Rollup.

- Live app: [https://clueraid-solana.vercel.app](https://clueraid-solana.vercel.app)
- Source: [https://github.com/angeldavid218/clueraid](https://github.com/angeldavid218/clueraid)
- Game program: [`Fwb7CgKHFRRFgbSn9ZYRvgb3J2yc9tnq1M69B7WmhMM2`](https://explorer.solana.com/address/Fwb7CgKHFRRFgbSn9ZYRvgb3J2yc9tnq1M69B7WmhMM2?cluster=devnet)

MagicBlock's TEE checks sealed answers and player guesses. Solana holds the prize vault and the public winner.

## Pitch

Puzzle games are easy to host and hard to keep fair. If the answer sits in a public transaction, anyone can copy it. If the prize sits in a creator wallet, anyone can walk away with it.

ClueRaid splits those jobs:

- **Public custody.** The prize lives in a Solana token vault that only the program can spend.
- **Private checking.** Guesses and the sealed answer go to a TEE session, not to a ClueRaid server and not to a base-layer instruction.
- **Public result.** After a sanitized commit, Solana records the winner. Claim pays that winner. If nobody solves the challenge before the deadline, the vault refunds the creator.

That is the product: a skill race with hidden answers and a prize that follows the rules.

## Who it is for

| Role | What they do |
| --- | --- |
| Creator | Publishes clues, funds the vault, seals the answer, and cannot win their own challenge. |
| Player | Reads the clues, submits guesses from the browser, and claims if they are the recorded winner. |
| Spectator | Sees clues, deadline, vault, and the public winner after settlement. |

This hackathon build is **Solana Devnet only**. Prizes are test tokens. It is a live prototype, not a mainnet product.

## Try the live demo

1. Open [https://clueraid-solana.vercel.app](https://clueraid-solana.vercel.app).
2. Install Phantom or Solflare and switch the wallet to **Devnet**.
3. Open [Challenges](https://clueraid-solana.vercel.app/challenges). Live Devnet records are listed above the demo fixtures.
4. Open a live raid, for example [Challenge 1797914821975](https://clueraid-solana.vercel.app/challenges/1797914821975).
5. Connect the wallet to create a challenge, submit a guess, or settle a finished raid.

Creating a challenge needs Devnet SOL for fees and a token account for mint [`HWW1AhtWgbji5bRc5N2y8oRnAFDXSSNVVXgugsPZGtw7`](https://explorer.solana.com/address/HWW1AhtWgbji5bRc5N2y8oRnAFDXSSNVVXgugsPZGtw7?cluster=devnet). Guesses go to `https://devnet-tee.magicblock.app`, not to Solana L1.

## How a raid works

1. A creator opens a challenge, deposits the prize, and seals the answer on the TEE path.
2. Players study the public clues and submit guesses from a connected wallet.
3. The private session checks each guess. The first accepted correct guess latches the winner.
4. Settlement writes a public result: challenge, winner, and settled status. Answer bytes are wiped before that commit.
5. The winner claims the vault. If the deadline passes with no winner, anyone can trigger the refund.

Guesses never travel through Solana Actions, query strings, or an application backend. The view-only Action routes refuse guess submissions on purpose.

## Architecture

Created by **Angel Serrano** ([angeldavid218](https://github.com/angeldavid218)). MagicBlock supplies the private execution layer. ClueRaid is the game built on top of it.

```mermaid
flowchart LR
  creator[Creator wallet]
  player[Player wallet]
  web[ClueRaid web app]
  l1[Solana Devnet]
  vault[Prize vault]
  tee[MagicBlock TEE]
  session[Private session]

  creator --> web
  player --> web
  web -->|create, finalize, claim, refund| l1
  web -->|seal answer and guesses| tee
  l1 --> vault
  tee --> session
  session -->|sanitized winner| l1
  l1 -->|claim or refund| vault
```

The prize stays on Solana. The answer and guesses go only to MagicBlock's TEE. After the session is wiped, Solana records the winner and the vault pays out.

## Live stack

| Layer | Choice |
| --- | --- |
| Web app | Next.js 16, React 19, Tailwind CSS, DaisyUI |
| Wallet and RPC | `@solana/kit`, `@solana/react`, wallet plugin |
| Game program | [`Fwb7CgKHFRRFgbSn9ZYRvgb3J2yc9tnq1M69B7WmhMM2`](https://explorer.solana.com/address/Fwb7CgKHFRRFgbSn9ZYRvgb3J2yc9tnq1M69B7WmhMM2?cluster=devnet) on Devnet |
| Private execution | MagicBlock TEE, `https://devnet-tee.magicblock.app` |
| Prize mint | [`HWW1AhtWgbji5bRc5N2y8oRnAFDXSSNVVXgugsPZGtw7`](https://explorer.solana.com/address/HWW1AhtWgbji5bRc5N2y8oRnAFDXSSNVVXgugsPZGtw7?cluster=devnet) |

Experimental milestone programs are not the game contract. The upgrade authority is still active on this Devnet deployment.

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/web` | Production Next.js app. This is the Vercel project root. |
| `game/` | Anchor program, IDL, and Devnet evidence. Local keypairs stay out of git. |
| `experiments/` | Earlier program spikes. Not the live game. |
| `spikes/` | Privacy and settlement probes. |
| `docs/` | Local planning notes. Ignored by git. |

## Run locally

Requirements: Node.js 20+, npm, and a Devnet wallet with SOL for fees. Creating a challenge also needs a token account for the prize mint.

```bash
cd apps/web
cp .env.example .env.local
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). From the repo root you can also run `npm run dev`.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Local development server |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript check |
| `npm test` | Unit tests and a live Devnet decode |

## Environment

Copy `apps/web/.env.example` for local work. Production builds also read `apps/web/.env.production`. All of these values are public Devnet settings.

| Variable | Production value |
| --- | --- |
| `NEXT_PUBLIC_SOLANA_CLUSTER` | `devnet` |
| `NEXT_PUBLIC_SOLANA_RPC_URL` | `https://api.devnet.solana.com` |
| `NEXT_PUBLIC_CLUERAID_PROGRAM_ID` | `Fwb7CgKHFRRFgbSn9ZYRvgb3J2yc9tnq1M69B7WmhMM2` |
| `NEXT_PUBLIC_CLUERAID_VERIFIED_LAYOUT` | `option-b-challenge-v1` |
| `NEXT_PUBLIC_MAGICBLOCK_TEE_RPC` | `https://devnet-tee.magicblock.app` |
| `NEXT_PUBLIC_CLUERAID_PRIZE_MINT` | `HWW1AhtWgbji5bRc5N2y8oRnAFDXSSNVVXgugsPZGtw7` |
| `NEXT_PUBLIC_CLUERAID_ENABLE_CREATE` | `true` |
| `NEXT_PUBLIC_CLUERAID_ENABLE_GUESS` | `true` |
| `NEXT_PUBLIC_CLUERAID_ENABLE_FINALIZE` | `true` |
| `NEXT_PUBLIC_CLUERAID_ENABLE_CLAIM` | `true` |
| `NEXT_PUBLIC_CLUERAID_ENABLE_REFUND` | `true` |

The app defaults to the verified Devnet program if those variables are missing. Set a write flag to `false` to disable that action. TEE writes never fall back to the public Devnet RPC.

Public Devnet RPC can rate-limit. For a busy demo, point `NEXT_PUBLIC_SOLANA_RPC_URL` at a dedicated Devnet endpoint.

## Deploy to Vercel

The deployable app lives in `apps/web`.

### Dashboard

1. Import this repository into Vercel.
2. Set **Root Directory** to `apps/web`.
3. Keep the Next.js framework preset. Install command `npm ci`. Build command `npm run build`.
4. Add the environment variables from the table above for Production, Preview, and Development.
5. Deploy.

`NEXT_PUBLIC_` values are inlined at build time. After changing them, redeploy.

### CLI

```bash
cd apps/web
npx vercel
npx vercel --prod
```

If the CLI is logged out, `npx vercel deploy --temporary` creates a short-lived production URL. Claim that deployment in Vercel before it expires, then keep deploying with `npx vercel --prod`.

Do not commit `.env.local`, wallet keypairs, or `game/keys`.

## App routes

| Route | Purpose |
| --- | --- |
| `/` | Landing page and product loop |
| `/challenges` | Devnet catalog plus separate demo fixtures |
| `/challenges/[id]` | Play page, TEE guess form, and settlement panel |
| `/create` | Creator flow. Funding is L1. Permission and seal go to the TEE |
| `/create/rules` | Creator guidance |
| `/api/actions` | Solana Actions discovery. View only |
| `/api/actions/challenges/[id]` | Challenge metadata. Guesses are rejected |

## Trust and demo boundaries

- Other players and Solana history should not see guess or answer bytes. The TEE operator can.
- A confirmed claim means L1 paid `Challenge.winner`. It is not a cryptographic attestation of TEE execution.
- "First" means first accepted by the private execution scheduler, not first seen on the Solana leader schedule.
- Some UI surfaces still mix demo fixtures with live Devnet records. Treat on-chain challenge pages as the source of truth for a raid.
- This repository is a hackathon prototype. It is not audited for mainnet value.

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 Angel Serrano.
