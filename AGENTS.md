# ahoi-bot

Discord bot for After Hours Outreach. It posts patrol events into a Discord
channel and lets members join and leave them with buttons. Deployment and manual
testing are in [deployment.md](deployment.md). [dev_plan.md](dev_plan.md) is the
original design, kept for background; this file and the code replace it.

**Start here:** read [TODO.md](TODO.md) for current status, decisions made so
far, and the next steps.

## Relationship to the website repo

The website lives in a separate repo, `afterhoursoutreach.ca`, and is the
single source of truth for users, approvals, events and signups. This bot
stores only which Discord message shows which patrol.

- Both are Workers on the same Cloudflare account and talk through service
  bindings with RPC: the bot's `WEBSITE` binding points to Worker
  `afterhoursoutreach-ca`, entrypoint `BotApi`. The website can call
  `BotSync.patrolsChanged` for instant updates; the bot also checks every minute.
- `src/contract.ts` is identical to the website's `src/server/bot/contract.ts`.
  Make every change additive (optional fields first, bot support shipped before
  the website relies on it), so the repos never need to deploy in lockstep.
- Record website changes made for the bot in `main_site_changes.md`.
- Both use one Discord application. The website owns linking, roles and
  nicknames; this bot owns the patrol channel and its buttons. Resetting the bot
  token means updating both Workers.
- The website's previews share a staging database and have Discord disabled.
  Only the production website Worker should be bound to this bot.

## How the channel stays in line

`syncChannel` (`src/sync/channel.ts`) is the only code that writes to the
channel. Each run reads the website and the channel, then makes the channel match.

- One run at a time, through a queue and a lease in D1.
- If either read fails, nothing changes. An error is never "no patrols".
- Discord orders messages by posting time, so patrols after a missing or
  misplaced one are posted again.
- The intent to post is saved before posting. If a run dies in between, the next
  one finds the message instead of posting twice.
- While `DISCORD_EVENTS_CHANNEL_ID` is blank, the bot does nothing.

## Names

dev_plan.md uses placeholder names. In this repo they are:

| Plan                              | Actual                      |
| --------------------------------- | --------------------------- |
| `patrol-discord-bot` Worker       | `ahoi-bot`                  |
| `patrol-bot` D1 database          | `ahoi-bot`                  |
| `patrol-bot-sync` queue           | `ahoi-bot-sync`             |
| `<website-backend-worker>`        | `afterhoursoutreach-ca`     |
| `docs/Discord_Bot_Plan.md`        | `dev_plan.md`               |
| `@cloudflare/vitest-pool-workers` | `@cloudflare/vitest-plugin` |

## Development

- `pnpm install`, then `pnpm typecheck` and `pnpm test`.
- `pnpm types` regenerates `worker-configuration.d.ts` from `wrangler.jsonc`;
  run it after changing bindings. `src/env.ts` narrows the bindings it can't
  type (`WEBSITE`, `SYNC_QUEUE`).
- After adding a migration, run `pnpm db:migrate:local`.
- In tests, pass a plain object implementing `BotApi` as `env.WEBSITE` and fake
  Discord with `fakeDiscord()` (test/helpers.ts). Never call real Discord or
  the real website from tests.
- `mock/` is a fake website Worker implementing `BotApi` for local testing on
  a real Discord test server (deployment.md Part A). It and the `mock` env in
  `wrangler.jsonc` are never deployed. When the contract changes, update the
  mock too.
- Do not deploy, apply remote migrations, or change secrets or Cloudflare
  resources unless explicitly asked.

## Security rules (from dev_plan.md, do not weaken)

- Verify the Ed25519 signature over the raw body before parsing; 401 on failure.
- Authorize only by the verified Discord user ID from the interaction, never by
  a username typed on the website.
- Send `allowed_mentions: { parse: [] }` on every message post and edit.
- The bot never decides who can join or leave; it shows what the website returned.
- Tokens live only in Wrangler secrets and are never logged.
