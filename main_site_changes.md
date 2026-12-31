# Changes to the main site

What this project changed in the website repo (`afterhoursoutreach.ca`), from
the bot's side. The website's git history has the details.

## `feat/discord-integration`

- **`BotApi`** (`src/server/bot/`, exported from `src/worker.ts`): `getChannel`,
  `join` and `leave`, as in `src/contract.ts`. It uses the website's own
  visibility, eligibility and capacity rules, and refuses to run in previews.
- **Linking is back**, controlled by `DISCORD_LINKING` (`organizers`, then
  `everyone`), so "Connect your AHOI account" replies have somewhere to go.
- **New Volunteer role, nicknames, and switching Discord accounts** are part of
  the website's role sync, not this bot.

## `feat/discord-instant-updates`

- A `DISCORD_BOT` service binding to this bot's `BotSync.patrolsChanged`, called
  after changes that can affect the channel. It needs this bot to be deployed
  first. Without it, posts update within a minute.
