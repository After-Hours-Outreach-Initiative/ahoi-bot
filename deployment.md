# Deploying and testing ahoi-bot

There are two separate guides here. Each is complete: follow one from top to
bottom without needing the other.

- **[Part A: Mock bot](#part-a-mock-bot)** runs the bot and a fake website on
  your computer, connected to a Discord test server. Nothing is deployed, and
  it needs no Cloudflare account and no real website. **Start here.**
- **[Part B: Real deployment](#part-b-real-deployment)** puts the bot on
  Cloudflare, connects it to the real website, and takes it live.

|              | Part A: mock                    | Part B: real                          |
| ------------ | ------------------------------- | ------------------------------------- |
| Bot runs on  | your computer (`pnpm dev:mock`) | Cloudflare (`pnpm run deploy`)        |
| Website      | fake, in `mock/`                | `afterhoursoutreach-ca` Worker        |
| Discord URL  | temporary tunnel                | `ahoi-bot.<subdomain>.workers.dev`    |
| IDs and keys | `.dev.vars.mock`                | `wrangler.jsonc` and Wrangler secrets |

The design is in [dev_plan.md](dev_plan.md).

---

# Part A: Mock bot

The `mock/` folder has a fake website: a small Worker that implements the same
`BotApi` as the real site, with made-up patrols and members you control from a
web page. A tunnel lets Discord reach the bot on your computer.

Do A1 to A4 once. Repeat A5 each time you want to run the mock.

## A1. Install the tools

1. Node 24 or newer and pnpm 11 (`corepack enable` picks the version from
   `package.json`).
2. `pnpm install` in this repo.
3. `cloudflared`, which provides the tunnel. It needs no Cloudflare login. On
   Ubuntu or WSL:

   ```bash
   curl -L -o /tmp/cloudflared.deb \
     https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb
   sudo dpkg -i /tmp/cloudflared.deb
   ```

   On macOS: `brew install cloudflared`.

## A2. Create the Discord application

1. Go to <https://discord.com/developers/applications> → **New Application**.
   Name it something members will recognize, e.g. "AHOI Patrols". Don't reuse
   the website's Discord application: it has the Manage Roles permission and
   its own bot token. A separate one keeps this bot's permissions minimal and
   lets either token be rotated without touching the other repo.
2. **General Information:** set the icon and description. Copy the
   **Application ID** and **Public Key** for A4. Neither is secret.
   Leave **Interactions Endpoint URL** empty for now.
3. **Installation:** Installation Contexts = **Guild Install** only. Install
   Link = **None**.
4. **Bot:**
   - **Reset Token** and copy it somewhere safe for A4. Discord shows it only
     once.
   - **Public Bot: OFF.** Requires OAuth2 Code Grant: **OFF**. All three
     privileged gateway intents: **OFF**.

## A3. Set up the test server

1. In Discord, **User Settings → Advanced → Developer Mode: on**. This adds
   **Copy ID** to right-click menus.
2. Create an empty server you control, with a text channel
   `#patrol-announcements`. The bot never creates channels.
3. Right-click the server icon → **Copy Server ID**, and right-click the
   channel → **Copy Channel ID**. You need both in A4.
4. Invite the bot: open this URL while signed in to Discord, replacing all of
   `<APPLICATION_ID>`, including the `<` and `>`, with the number from A2.

   ```
   https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot&permissions=84992
   ```

   `84992` is View Channels, Send Messages, Embed Links and Read Message
   History. The bot shows as **offline** in the member list; that is normal for
   a bot that only uses HTTP interactions.

5. If the channel is private, add the bot's role to it with those same four
   permissions.

## A4. Create your settings file

```bash
cp .dev.vars.example .dev.vars.mock
openssl rand -hex 32   # use this for OPS_TOKEN
```

Fill in every value in `.dev.vars.mock`: the application ID, public key and bot
token from A2, the server and channel IDs from A3, and the ops token. The file
is gitignored. Leave `wrangler.jsonc` alone; its IDs are for Part B.

## A5. Run it

1. Start these in three terminals in this repo, in order:

   ```bash
   pnpm mock:website   # 1: the fake website, http://localhost:8788
   pnpm dev:mock       # 2: the bot, http://localhost:8787
   pnpm tunnel         # 3: prints https://<random>.trycloudflare.com
   ```

   If the first two ask to continue with a database migration, answer yes. It
   only affects the local fake database.

2. Developer Portal → your application → **General Information → Interactions
   Endpoint URL** = `https://<random>.trycloudflare.com/interactions` → **Save
   Changes**. Discord checks it immediately.

The tunnel address changes every time you restart `pnpm tunnel`, so repeat
step 2 each time.

## A6. Things to try

Open <http://localhost:8788>:

1. **Add sample patrols.** Three posts appear in `#patrol-announcements`
   within a few seconds: a regular patrol, a 2-spot patrol, and a "Patrol +
   orientation".
2. **Click Join in Discord.** You aren't linked yet, so you get a private
   reply with a **Connect Discord** button. It opens the mock's link page,
   which only works on the computer running the mock. Choose a member type,
   link, then click Join again. You get "You're signed up" and the post's
   count goes up.
3. **Leave:** click Leave, try Cancel, then Leave → Yes, leave.
4. **Full:** on the mock page, add fake signups until a patrol is full. The
   post shows "This patrol is full" and Join is disabled. On the 8-spot
   patrol, a regular member gets "full" before all spots are taken, because
   spots are held for medics and new volunteers.
5. **Member states:** under Linked Discord accounts, switch yourself to
   "Awaiting approval" or "No recent website sign-in" and click Join.
6. **Event changes:** edit the time or meeting point, close sign-ups, cancel,
   hide (the post is removed), unhide, delete, or "Start now" (shows ended).
7. **Repair:** delete a bot post by hand in Discord, then click **Refresh all
   posts** on the mock page. The post comes back.
8. **Polling:** the deployed bot polls every minute. Locally, Wrangler doesn't
   run cron triggers, so the mock pushes each change to the bot instead. To
   run one poll by hand: `curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"`.

Logs from both Workers appear in their terminals.

## A7. Stop or start over

- **Stop:** press Ctrl+C in all three terminals, then clear the Interactions
  Endpoint URL or point it at the deployed bot (B5).
- **Start over with empty data:** stop both Workers and delete the `.wrangler`
  folders in the repo root and in `mock/`.

## A8. If something goes wrong

- **The invite link says "Invalid Form Body":** `client_id` isn't just the
  application ID number.
- **The portal won't save the endpoint URL:** check that it ends in
  `/interactions` and that `DISCORD_PUBLIC_KEY` in `.dev.vars.mock` matches the
  portal. Restart `pnpm dev:mock` after changing it. Save again while watching
  that terminal to see Discord's requests. One `401` is normal: Discord sends a
  bad request on purpose.
- **Posts appear, but buttons say the application didn't respond:** Discord
  can't reach the bot. The Interactions Endpoint URL is probably empty, unsaved
  or an old tunnel address.

---

# Part B: Real deployment

The bot is a single Cloudflare Worker named `ahoi-bot`. It runs on the **same
Cloudflare account** as the website Worker (`afterhoursoutreach-ca`), which is
required for the two to talk through service bindings.

You deploy against a test server first (B1 to B6), then switch to the real
server (B7).

> **Current state:** the real website doesn't export `BotApi` yet, so a deployed
> bot can't do anything useful until the website side (B6) ships.

## B1. Prerequisites

- Node 24 or newer and pnpm 11 (`corepack enable` picks the version from
  `package.json`), then `pnpm install` in this repo.
- Membership in the After Hours Outreach Cloudflare account
  (`76222ab803494dc84947546283e1a63a`, also set in `wrangler.jsonc`) with
  permission to edit Workers, D1 and Queues.
- A Discord account with **Manage Server** on a test server and, for B7, on the
  real server.

Run `wrangler` through pnpm (`pnpm wrangler …`) to use the version pinned in
this repo. Sign in and check that the right account is listed:

```bash
pnpm wrangler login
pnpm wrangler whoami
```

## B2. Create the Discord application

If you did Part A, you can reuse that application: skip to B3 and use the same
application ID, public key and bot token. An application has only one
Interactions Endpoint URL, so the mock and the deployed bot can't both receive
button clicks at the same time.

1. Go to <https://discord.com/developers/applications> → **New Application**.
   Name it something members will recognize, e.g. "AHOI Patrols". Don't reuse
   the website's Discord application: it has the Manage Roles permission and
   its own bot token. A separate one keeps this bot's permissions minimal and
   lets either token be rotated without touching the other repo.
2. **General Information:** set the icon and description. Copy the
   **Application ID** and **Public Key** for B4. Neither is secret.
   Leave **Interactions Endpoint URL** empty for now.
3. **Installation:** Installation Contexts = **Guild Install** only. Install
   Link = **None**.
4. **Bot:**
   - **Reset Token** and copy it somewhere safe for B4. Discord shows it only
     once.
   - **Public Bot: OFF.** Requires OAuth2 Code Grant: **OFF**. All three
     privileged gateway intents: **OFF**.

## B3. Set up the test server

If you did Part A, you can reuse that server and channel: you only need their
IDs.

1. In Discord, **User Settings → Advanced → Developer Mode: on**.
2. Create a text channel `#patrol-announcements`. The bot never creates
   channels; it only posts in the one you configure.
3. Right-click the server icon → **Copy Server ID**, and right-click the
   channel → **Copy Channel ID**. You need both in B4.
4. Invite the bot: open this URL while signed in to Discord, replacing all of
   `<APPLICATION_ID>`, including the `<` and `>`, with the number from B2.

   ```
   https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot&permissions=84992
   ```

   `84992` is View Channels, Send Messages, Embed Links and Read Message
   History, and nothing else. The bot shows as **offline**; that is normal.

5. If the channel is private, add the bot's role to it with those same four
   permissions.

## B4. Deploy the Worker

1. Create the database and queues (once):

   ```bash
   pnpm wrangler d1 create ahoi-bot
   pnpm wrangler queues create ahoi-bot-sync
   pnpm wrangler queues create ahoi-bot-sync-dlq
   ```

2. Fill in `wrangler.jsonc` and commit it. None of these are secret. Use the
   top-level settings, not the ones under `env.mock`.
   - `database_id`: printed by `d1 create`; replaces the all-zero placeholder.
   - `DISCORD_APPLICATION_ID` and `DISCORD_PUBLIC_KEY`: from B2.
   - `DISCORD_GUILD_ID` (server ID) and `DISCORD_EVENTS_CHANNEL_ID`: from B3.

3. Set the secrets. Both are required before the first deploy.

   ```bash
   pnpm wrangler secret put DISCORD_BOT_TOKEN   # paste the token from B2
   openssl rand -hex 32                         # generate an ops token
   pnpm wrangler secret put OPS_TOKEN           # paste the generated value
   ```

   Keep the ops token in your password manager; you need it to call
   `/ops/resync`.

4. Deploy. This applies the database migrations, then deploys the Worker.

   ```bash
   pnpm run deploy
   ```

5. The output ends with the Worker's URL. Check it:

   ```bash
   curl https://ahoi-bot.<subdomain>.workers.dev/
   # ahoi-bot is running.
   curl -i -X POST https://ahoi-bot.<subdomain>.workers.dev/interactions -d '{}'
   # HTTP/2 401 (no signature, rejected as required)
   ```

## B5. Connect Discord to the Worker

Developer Portal → your application → **General Information → Interactions
Endpoint URL** = `https://ahoi-bot.<subdomain>.workers.dev/interactions` →
**Save Changes**.

Discord immediately sends a signed PING and a deliberately bad request. It
saves the URL only if the Worker answers PONG and rejects the bad one. If it
refuses, check that `DISCORD_PUBLIC_KEY` in `wrangler.jsonc` matches the portal
and that you redeployed after changing it. Run `pnpm tail` and save again to see
the requests.

## B6. Connect the website (afterhoursoutreach.ca repo)

The bot needs one thing from the website: a `BotApi` class (a
`WorkerEntrypoint` with exactly the methods in `src/contract.ts`) exported from
the website's `src/worker.ts`. It wraps the website's existing event and signup
code. The bot polls it every minute, so the website doesn't need to call the
bot. [main_site_changes.md](main_site_changes.md) records what changed there.

Ship `BotApi` with a website deploy. It can go out before or after the bot;
until both are live, the bot's polls fail harmlessly and show up in its logs.
Then check that website events appear in the test channel and that Join and
Leave work.

Optional later: for instant updates after website signups, the website can
call the bot's `BotSync.eventChanged` through a `DISCORD_BOT` service binding
to `ahoi-bot`. Keep that binding off website previews, which share the staging
database.

## B7. Go live on the real server

1. Delete any test events on the website.
2. Invite the bot to the real server with the same URL as B3.
3. Create `#patrol-announcements`, visible to **admins and the bot only** for
   now. Give the bot's role a channel override: View Channel, Send Messages,
   Embed Links, Read Message History ✅. Nobody else needs Send Messages or
   Create Threads.
4. Set `DISCORD_GUILD_ID` and `DISCORD_EVENTS_CHANNEL_ID` to the real server's
   IDs in `wrangler.jsonc` and `pnpm run deploy`. The bot notices the channel
   changed and posts every current event fresh in the new channel within a
   minute. The old test posts stay where they were.
5. To post right away instead of waiting for the next poll:

   ```bash
   curl -X POST -H "Authorization: Bearer $OPS_TOKEN" \
     https://ahoi-bot.<subdomain>.workers.dev/ops/resync
   ```

6. Admins check the posts and test Join and Leave with their own accounts.
7. Open the channel to members: allow View Channel and Read Message History for
   the **Volunteer** role only. The website's role sync already manages that
   role. Pin a short how-to.
8. Remove the bot from the test server, or leave it; it ignores other servers.

## B8. Deploying changes

- **Code only:** `pnpm run deploy`.
- **New migration:** `pnpm run deploy` applies it first.
- **Changed `vars`** (e.g. a channel ID): edit `wrangler.jsonc`, then
  `pnpm run deploy`.
- **Contract changes:** additive only. Ship the bot's support first, then the
  website change (dev_plan.md §11).

### Deploying from CI (not enabled yet)

`.github/workflows/ci.yml` runs typecheck and tests on every PR and push to
`main`. To also deploy on `main`, add a job using `cloudflare/wrangler-action`
that runs `pnpm run deploy`, with repository secrets:

- `CLOUDFLARE_ACCOUNT_ID`: `76222ab803494dc84947546283e1a63a`
- `CLOUDFLARE_API_TOKEN`: an account API token with Workers Scripts: Edit,
  D1: Edit and Queues: Edit on this account only.

## B9. Operations

- **Logs:** `pnpm tail`, or Cloudflare dashboard → Workers & Pages → `ahoi-bot`
  → Logs.
- **Stop posting:** remove the bot's Send Messages permission on the channel
  (instant), or set `"crons": []` in `wrangler.jsonc` and `pnpm run deploy`.
- **Stop buttons:** clear the Interactions Endpoint URL in the Developer
  Portal.
- **Roll back:** `pnpm wrangler rollback`.
- **Leaked bot token:** Developer Portal → Bot → **Reset Token**, then
  `pnpm wrangler secret put DISCORD_BOT_TOKEN`.
- **Stuck syncs:** check the `ahoi-bot-sync-dlq` queue in the dashboard, then
  call `/ops/resync`.
