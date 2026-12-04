# ahoi-bot

Discord bot for After Hours Outreach. It posts patrol events into a Discord
channel and lets members join and leave them with buttons. The design is in
[dev_plan.md](dev_plan.md); deployment and manual testing are in
[deployment.md](deployment.md).

**Start here:** read [TODO.md](TODO.md) for current status, decisions made so
far, and the next steps.

## Relationship to the website repo

The website lives in a separate repo, `afterhoursoutreach.ca`, and is the
single source of truth for users, approvals, events and signups. This bot
stores only a mapping from event IDs to Discord message IDs.

- Both are Workers on the same Cloudflare account and talk through service
  bindings with RPC: the bot's `WEBSITE` binding points to Worker
  `afterhoursoutreach-ca`, entrypoint `BotApi`. The bot polls `listEvents`
  every minute instead of the website calling the bot after each change, so
  the website needs as few changes as possible. `BotSync.eventChanged` exists
  for instant updates (the mock uses it) but the website doesn't call it yet.
- Keep website changes minimal: `BotApi` should wrap existing website code.
  Record every website change in `main_site_changes.md`.
- `src/contract.ts` mirrors the website's `BotApi` types. Keep them in sync and
  make every change additive (optional fields first, bot support shipped before
  the website relies on it), so the repos never need to deploy in lockstep.
- Linking reuses the website's existing Discord OAuth link
  (`src/server/discord/`, table `discord_link`) instead of dev_plan.md §4.2's
  token flow. The bot only sees `not_linked` plus a URL, so how the website
  links accounts can change without touching the bot.
- Deviations from dev_plan.md: per-role groups ship now, minute polling
  replaces the website's sync hook, and `createLinkToken` is gone.
- The website's previews share a staging database and have Discord disabled.
  Only the production website Worker should be bound to this bot.

## Names

dev_plan.md uses placeholder names. In this repo they are:

| Plan                              | Actual                      |
| --------------------------------- | --------------------------- |
| `patrol-discord-bot` Worker       | `ahoi-bot`                  |
| `patrol-bot` D1 database          | `ahoi-bot`                  |
| `patrol-bot-sync` queue           | `ahoi-bot-sync`             |
| `patrol-bot-sync-dlq` queue       | `ahoi-bot-sync-dlq`         |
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
- The bot never decides capacity; it shows what the website's `join` returned.
- Tokens live only in Wrangler secrets and are never logged.
