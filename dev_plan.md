# Discord Bot Plan: Patrol Events Bot

> The original design, kept for background. The bot has since moved on:
> [AGENTS.md](AGENTS.md) describes how it works now.

> **For the coding agent:** this plan describes the design and the parts that must be right for the integration to work securely. Names, fields and payload shapes are **placeholders**. Check them against the website/backend repo and adapt them. Items marked **REQUIRED** must not be weakened while doing so.

---

## 1. Summary

- The website (and its backend Workers) is the **single source of truth**. Admins create and manage events **only on the website**. No admin actions and no slash commands in Discord.
- The bot posts every event into `#patrol-announcements` and keeps the post updated: title, date/time, `signed up / capacity`.
- Each post has **Join**, **Leave** (with an "Are you sure?" step) and **View on website** buttons.
- Discord signups run through the website's normal signup logic, including approval checks and **rejecting when full**.
- **Runtime:** one TypeScript **Cloudflare Worker** using Discord's **HTTP interactions** (no Gateway, no always-on process), **D1** (a tiny mapping table), **Queues** (reliable post/edit) and an hourly **Cron** (self-healing). It fits the Workers Free plan.
- **Website ↔ bot communication** uses **Service Bindings with RPC** (both are Workers on the same Cloudflare account). The internal calls are never exposed on the public internet, so no shared secrets are needed for them.
- **Identity:** website users get a verified `discord_user_id`, linked once through a link the bot shows the first time someone clicks Join. Typed-in Discord usernames are never used for authorization (§4).
- The bot shows "offline" in the member list. That is normal for HTTP-only bots.

**Packages:** `hono` (routing), `discord-api-types` (types), `discord-interactions` (signature verification; or ~15 lines of `crypto.subtle.verify("Ed25519", …)`), `zod` (validating data at the boundary), and `wrangler`, `typescript`, `vitest`, `@cloudflare/vitest-pool-workers`. Discord REST calls use a small `fetch` wrapper.

---

## 2. Architecture

```
  Browser ─────▶ WEBSITE BACKEND WORKER (source of truth)
                 users, approvals, events, signups, users.discord_user_id
                 exports RPC entrypoint  BotApi  ◀───────────────┐
                 calls env.DISCORD_BOT.eventChanged(id) ──┐      │ env.WEBSITE.*
                                                          ▼      │ (service binding)
                 BOT WORKER (patrol-discord-bot) ────────────────┘
                 exports RPC entrypoint  BotSync
                 fetch:  POST /interactions  ◀── Discord (signed button clicks)
                         POST /ops/resync    ◀── you (bearer token, optional)
                 queue:  render + post/edit/delete Discord messages
                 cron:   hourly reconcile
                 D1:     event_id → discord message_id
                           │
                           ▼ Discord REST API (bot token)
                        DISCORD
```

### 2.1 RPC contracts (via Service Bindings)

**Website exports `BotApi`** (a named `WorkerEntrypoint` in the website backend Worker):
```ts
getEvent(eventId: string): Promise<BotEvent | null>          // null = deleted
listSyncableEvents(): Promise<{ id: string; updatedAt: string }[]> // upcoming + ended in last ~2 days
join(eventId: string, discordUserId: string): Promise<JoinResult>
leave(eventId: string, discordUserId: string): Promise<LeaveResult>
createLinkToken(input: { discordUserId: string; discordUsername: string;
                         pending?: { action: "join"; eventId: string } }): Promise<{ url: string; expiresAt: string }>

type BotEvent = {
  id: string; title: string;
  startsAt: string; endsAt?: string;          // ISO
  capacity: number; signupCount: number;
  status: "open" | "full" | "cancelled" | "ended";
  url: string;                                // public event page
  // future, optional: slots?, attendees? (see §11)
};
type JoinResult  = { status: "joined" | "already_joined" | "full" | "closed" | "not_linked" | "not_approved" | "not_found"; message?: string };
type LeaveResult = { status: "left" | "not_joined" | "locked" | "not_linked" | "not_found"; message?: string };
```

**Bot exports `BotSync`:**
```ts
eventChanged(eventId: string, reason: "created" | "updated" | "deleted" | "signups"): Promise<void> // enqueues a sync
```

Bindings:
- bot `wrangler.jsonc`: `"services": [{ "binding": "WEBSITE", "service": "<website-backend-worker-name>", "entrypoint": "BotApi" }]`
- website `wrangler` config: `"services": [{ "binding": "DISCORD_BOT", "service": "patrol-discord-bot", "entrypoint": "BotSync" }]`

RPC needs a recent `compatibility_date` on both Workers. If the website backend can't export a named entrypoint (for example, its framework controls the export), fall back to HTTP over the same service binding with a bearer token. The method shapes stay the same.

### 2.2 Flow: event created, edited or signups changed
1. The website commits the change, then calls `ctx.waitUntil(env.DISCORD_BOT?.eventChanged(id, reason).catch(log))`. This is fire-and-forget; website actions must never fail because the bot is down.
2. `eventChanged` puts `{ eventId }` on the queue.
3. The queue consumer (`max_concurrency: 1`, `max_batch_timeout: 3`, dedupes ids per batch) does: `getEvent` → render → SHA-256 hash of the payload, then:
   - no D1 row → `POST /channels/{ch}/messages`, then insert the row
   - hash changed → `PATCH` the message. If Discord returns 404 (someone deleted it), re-post and update the row.
   - `getEvent` returns null → `DELETE` the message and the row
   - Discord 429 → `msg.retry({ delaySeconds: ceil(retry_after) })`. 5xx or network errors → retry after 10 s. Messages go to a dead-letter queue after 5 retries.
4. **Hourly cron:** `listSyncableEvents()` → enqueue each. This repairs anything missed, flips past events to "ended", and backfills after go-live. The hash check means unchanged events cost no Discord calls.

### 2.3 Flow: Join
1. Verify the signature (**REQUIRED**; return 401 on failure). Ignore any `guild_id` other than the configured server.
2. `custom_id = "v1:join:<eventId>"`. `discordUserId = interaction.member?.user.id ?? interaction.user?.id`.
3. Respond right away with **type 5, flags 64**: a deferred, **ephemeral** reply that only the clicker sees. Discord requires a response within 3 s.
4. In `ctx.waitUntil`: call `env.WEBSITE.join(eventId, discordUserId)`, then edit the reply with `PATCH /webhooks/{appId}/{token}/messages/@original`: "✅ You're signed up", "This patrol is full", "Your account is awaiting approval", and so on. For `not_linked`, show the link flow (§4.2).
5. Call `eventChanged(eventId, "signups")` so the public count updates. The website hook will also fire; duplicates are deduped and harmless.

### 2.4 Flow: Leave (with confirmation)
1. **Leave** → respond **type 4, ephemeral**: "Leave *Saturday Night Patrol*?" with buttons **Yes, leave** (`v1:leave-confirm:<id>`, danger) and **Cancel** (`v1:cancel`).
2. **Yes, leave** → respond **type 6** (deferred update), call `env.WEBSITE.leave(...)`, then edit `@original` (the confirmation message itself) to show the result with no buttons. Enqueue a sync.
3. **Cancel** → respond **type 7**: "No changes made", buttons removed.

If a background step throws, always replace the "thinking…" reply with an error that links to the event page.

### 2.5 Count accuracy and "full" (REQUIRED)
- **The website's `join` must check capacity and insert atomically**, because Discord and web signups can arrive at the same moment. On D1, use a single conditional statement (`INSERT … SELECT … WHERE (SELECT COUNT(*) …) < capacity`) and check `meta.changes`, or the website DB's equivalent. Never count first and insert separately.
- The bot never decides whether an event is full; it only shows what `join` returned.
- The posted count is refreshed after every change, within a few seconds (queue batch window plus Discord latency). The hourly cron catches anything missed.
- When `status` is `full`, the render **disables** the Join button. That's for convenience only; the website still rejects.

---

## 3. Rendering

Example:
```
## Saturday Night Patrol
📅 <t:1767240000:F> (<t:1767240000:R>)
👥 **7 / 12** signed up
```
- Buttons in one action row: **Join** (success; disabled when full, cancelled or ended), **Leave** (secondary; hidden when ended or cancelled), **View on website** (link style, `url`).
- `<t:UNIX:F>` / `<t:UNIX:R>` show in each viewer's own timezone.
- Cancelled → title prefixed with **CANCELLED**. Ended → a "This patrol has ended" line.
- Escape Discord markdown characters in `title`.
- **REQUIRED:** send `allowed_mentions: { parse: [] }` on every post and edit.
- Keep the renderer a pure function `render(event: BotEvent) → MessagePayload` so future layouts (§11) only touch this file and its tests.

---

## 4. Identity and linking

### 4.1 Why the bot can't simply match the Discord username entered on the website
Interaction payloads are signed by Discord, so the **Discord user ID in a verified request can't be faked**. A username typed into the website signup form, though, isn't proven to belong to the person typing it. A typo, a friend's name, or a username that its previous owner gave up and someone else claimed would let a different Discord user join or withdraw that member from patrols.

**Decision:** authorize only by `users.discord_user_id` (the immutable numeric ID), set through a flow that proves control of **both** accounts. A username field can stay on the website signup form as informational data for admins.

### 4.2 Link flow (started by the first Join click)
1. `join` returns `not_linked`.
2. The bot calls `env.WEBSITE.createLinkToken({ discordUserId, discordUsername, pending: { action: "join", eventId } })`. The website stores a **hashed, single-use token with a 15-minute expiry** and returns `url`.
3. The bot's ephemeral reply shows "Connect your website account (one-time)" with a link button. Only the clicker can see an ephemeral message, which is what proves Discord ownership.
4. The website page `/link/discord?token=…`:
   - not logged in → log in or sign up, then return to this page
   - shows **"Allow Discord user @alice to sign up for patrols as you (Jane Doe)?" [Confirm] [Cancel]**. **REQUIRED:** Confirm is a CSRF-protected POST. Without this step, an attacker could send a logged-in member a link carrying the attacker's Discord ID.
   - on confirm: set `discord_user_id` (**UNIQUE**; refuse if it's already linked to someone else), mark the token as used, run the pending join if the user is approved, and show the result.
5. Later clicks work instantly.

**Optional hardening (off at launch):** after Confirm, run Discord OAuth2 (`identify` scope) and require the resulting user ID to match the token. Put it behind a feature flag in the link handler.
**Optional:** "Connect / Disconnect Discord" on the profile page, and a Discord column with an "unlink" action on the admin users page.

### 4.3 Other security requirements
- Join and leave are **idempotent**, so double clicks and replays are harmless.
- Discord IDs are stored as **strings** (they exceed JavaScript's safe integer range).
- The bot token lives only in Wrangler secrets. Never log tokens.
- `BotApi` exposes only the methods in §2.1. It is not a general admin API.

---

## 5. Website repo changes

1. **Data:** `users.discord_user_id` (nullable, unique, string) and `users.discord_username` (display only). A `discord_link_tokens` table (`token_hash`, `discord_user_id`, `discord_username`, `pending_action`, `expires_at`, `used_at`).
2. **`BotApi` entrypoint** (§2.1). `join` and `leave` **call the same service functions the web UI uses**, with the atomic capacity check (§2.5).
3. **Link page** `/link/discord` (§4.2).
4. **Sync hook:** after every event create, update, cancel or delete and every signup change (web or Discord), call `env.DISCORD_BOT?.eventChanged(id, reason)` inside `waitUntil`. Guard it with `DISCORD_SYNC_ENABLED` as a kill switch.
5. **Binding** `DISCORD_BOT` → `patrol-discord-bot` / `BotSync`. Add it after the bot Worker is first deployed, since a binding's target must exist.

---

## 6. Bot repo layout

```
patrol-discord-bot/
├── CLAUDE.md                    # how this repo relates to the website repo (see chat notes)
├── docs/Discord_Bot_Plan.md     # this file
├── src/
│   ├── index.ts                 # exports default { fetch, queue, scheduled } and class BotSync
│   ├── env.ts                   # Env: DB, SYNC_QUEUE, WEBSITE (Service<BotApi>), vars, secrets
│   ├── contract.ts              # BotApi / BotEvent / result types (mirror of the website's; keep in sync)
│   ├── discord/
│   │   ├── verify.ts            # Ed25519 signature check
│   │   ├── rest.ts              # postMessage, editMessage, deleteMessage, editOriginal; 429 handling
│   │   └── components.ts        # buttons + custom_id encode/decode ("v1:<action>:<id>", ≤100 chars)
│   ├── interactions/
│   │   ├── router.ts            # PING→PONG, component dispatch, guild check
│   │   ├── join.ts
│   │   └── leave.ts             # leave prompt, leave-confirm, cancel
│   ├── sync/
│   │   ├── consumer.ts          # queue handler
│   │   ├── reconcile.ts         # cron handler + /ops/resync
│   │   └── store.ts             # D1 event_messages access
│   └── render/eventMessage.ts   # BotEvent → message payload (pure)
├── migrations/0001_init.sql
├── test/
│   ├── fixtures/event.json
│   ├── render.test.ts           # open / full / cancelled / ended snapshots; mention + markdown escaping
│   ├── components.test.ts       # custom_id round-trip, unknown versions
│   ├── verify.test.ts           # generated keypair: valid / tampered / wrong key
│   ├── interactions.test.ts     # each join/leave status, confirm/cancel, 401 on bad signature
│   └── consumer.test.ts         # post / no-op / edit / 404-repost / delete / 429-retry
├── .github/workflows/ci.yml     # typecheck + tests on PR; deploy on main (wrangler-action)
├── wrangler.jsonc
├── vitest.config.ts, tsconfig.json, package.json
└── .dev.vars.example
```
In tests, mock `env.WEBSITE` as a plain object implementing `BotApi`, and mock Discord REST with `fetchMock`.

**`migrations/0001_init.sql`**
```sql
CREATE TABLE event_messages (
  event_id         TEXT PRIMARY KEY,
  channel_id       TEXT NOT NULL,
  message_id       TEXT NOT NULL,
  last_render_hash TEXT NOT NULL,
  updated_at       INTEGER NOT NULL
);
```

**`wrangler.jsonc` (sketch)**
```jsonc
{
  "name": "patrol-discord-bot",
  "main": "src/index.ts",
  "compatibility_date": "2026-11-01",
  "observability": { "enabled": true },
  "vars": {
    "DISCORD_APPLICATION_ID": "…",
    "DISCORD_PUBLIC_KEY": "…",
    "DISCORD_GUILD_ID": "…",            // test server first, real server at go-live
    "DISCORD_EVENTS_CHANNEL_ID": "…"
  },
  "services": [{ "binding": "WEBSITE", "service": "<website-backend-worker>", "entrypoint": "BotApi" }],
  "d1_databases": [{ "binding": "DB", "database_name": "patrol-bot", "database_id": "…", "migrations_dir": "migrations" }],
  "queues": {
    "producers": [{ "binding": "SYNC_QUEUE", "queue": "patrol-bot-sync" }],
    "consumers": [{ "queue": "patrol-bot-sync", "max_batch_size": 10, "max_batch_timeout": 3,
                    "max_retries": 5, "max_concurrency": 1, "dead_letter_queue": "patrol-bot-sync-dlq" }]
  },
  "triggers": { "crons": ["7 * * * *"] }   // hourly
}
```
Secrets (`wrangler secret put`): `DISCORD_BOT_TOKEN`, `OPS_TOKEN` (for `/ops/resync`).

---

## 7. Discord Developer Portal setup

One application is used for both the test server and the real server. The bot only acts in the server set in `DISCORD_GUILD_ID`.

1. <https://discord.com/developers/applications> → **New Application** ("Patrol Bot").
2. **General Information:** set the icon and description. Copy the **Application ID** and **Public Key** into the vars. Leave **Interactions Endpoint URL** empty until step 6.
3. **Installation:** Installation Contexts = **Guild Install** only. Install Link = **None**.
4. **Bot:**
   - **Reset Token** → save it as the `DISCORD_BOT_TOKEN` secret.
   - **Public Bot: OFF.** Requires OAuth2 Code Grant: OFF. **All privileged intents: OFF.**
   - Set the bot's name and avatar.
5. **OAuth2 → URL Generator:** scope `bot`. Permissions **View Channels, Send Messages, Embed Links, Read Message History** only. Open the URL and add the bot to the **test server**.
6. After the first deploy: set **Interactions Endpoint URL** = `https://patrol-discord-bot.<subdomain>.workers.dev/interactions` (or a custom domain) and save. Discord checks that PING gets a PONG and that a bad signature is rejected before it accepts the URL.

## 8. Discord server setup (test server now, real server at go-live)
1. Turn on Developer Mode (User Settings → Advanced) so you can **Copy ID** on servers and channels.
2. Create `#patrol-announcements`:
   - `@everyone`: View ✅, Read History ✅, **Send Messages ❌**, Create Threads ❌.
   - Bot role, as a channel override: View, Send, Embed Links, Read History ✅.
3. Copy the server ID → `DISCORD_GUILD_ID` and the channel ID → `DISCORD_EVENTS_CHANNEL_ID`.

---

## 9. Build, deploy and test

### 9.1 Deploy order
1. **Website deploy #1:** data changes, `BotApi` entrypoint, link page. The sync hook code can ship guarded by `env.DISCORD_BOT?` and `DISCORD_SYNC_ENABLED=false`.
2. **Bot:**
   ```bash
   npx wrangler d1 create patrol-bot                # paste id into wrangler.jsonc
   npx wrangler queues create patrol-bot-sync
   npx wrangler queues create patrol-bot-sync-dlq
   npx wrangler d1 migrations apply patrol-bot --remote
   npx wrangler secret put DISCORD_BOT_TOKEN
   npx wrangler secret put OPS_TOKEN
   npx wrangler deploy
   ```
   Then set the Interactions Endpoint URL (§7.6).
3. **Website deploy #2:** add the `DISCORD_BOT` binding and set `DISCORD_SYNC_ENABLED=true`.
4. CI: on PR, run `typecheck` and `test`. On `main`, run `d1 migrations apply --remote` then `wrangler deploy` using `cloudflare/wrangler-action` with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

### 9.2 Testing against the live website (test server)
Use clearly named test events, e.g. "TEST – ignore", and delete them afterwards. Use `npx wrangler tail` while testing. Checklist:
1. Create an event → the post appears within seconds and looks right on desktop and mobile.
2. Edit the title or time → the post updates in place.
3. **Join** as an unlinked user → connect link → log in → confirm → linked and joined → count updates.
4. Join again → "already signed up". Leave → Cancel → no change. Leave → Yes → left, count updates.
5. Linked but unapproved account → "awaiting approval".
6. Join or leave on the website → the Discord count updates.
7. Set capacity to 1 or 2, then join from Discord **and** the website at the same moment → the count never exceeds capacity, the extra person gets "full", and Join is disabled.
8. Cancel or delete the event → the post shows CANCELLED or is removed.
9. Delete the bot's post by hand, then edit the event → the post is re-created.
10. Try linking a Discord account that's already linked to another user → refused. Use an expired or already-used token → error page.
11. Put `@everyone` in a title → nobody is pinged.

Local development is optional: `wrangler dev` plus `cloudflared tunnel --url http://localhost:8787`, with the Interactions URL temporarily pointed at the tunnel. Deploy-and-tail is usually simpler for a project this size.

### 9.3 Go-live (switching to the real server)
1. Delete the test events on the website.
2. Invite the bot to the real server (same URL as §7.5) and create `#patrol-announcements` **visible to admins and the bot only**.
3. Update `DISCORD_GUILD_ID` and `DISCORD_EVENTS_CHANNEL_ID`. Clear the mapping table: `npx wrangler d1 execute patrol-bot --remote --command "DELETE FROM event_messages"`. Deploy.
4. Backfill: `curl -X POST -H "Authorization: Bearer $OPS_TOKEN" https://…/ops/resync`, or wait for the hourly cron.
5. Admins check the posts and test join and leave with their own accounts. Then make the channel visible to `@everyone` and pin a short how-to ("Click Join. The first time, you'll connect your website account once.").
6. Remove the bot from the test server (or keep it; it ignores other servers).

### 9.4 Operations
- **Logs:** Workers → patrol-discord-bot → Logs, or `wrangler tail`. Log action, eventId, Discord user ID and result status.
- **Kill switches:** `DISCORD_SYNC_ENABLED=false` on the website stops posting. Clearing the Interactions Endpoint URL stops buttons.
- **Rollback:** `wrangler rollback`.
- **Leaked bot token:** Portal → Bot → Reset Token → `wrangler secret put DISCORD_BOT_TOKEN`.
- **Stuck syncs:** check the dead-letter queue, then call `/ops/resync`.

---

## 10. Implementation notes

- Verify the signature over the **raw** request body before `JSON.parse`.
- Discord REST base is `https://discord.com/api/v10`. Use the `Authorization: Bot <token>` header and a `User-Agent: DiscordBot (<url>, 1.0)` header. Follow-ups through `/webhooks/{appId}/{token}/…` need no bot token and are valid for 15 minutes.
- Interaction response types: 1 PONG, 4 message, 5 deferred message, 6 deferred update, 7 update. Ephemeral is `flags: 64`.
- Unknown or old `custom_id` versions → "This button is outdated", and enqueue a sync to refresh the post.
- Keep queue batches ≤ 10 events (free-plan subrequest limits).

---

## 11. Future changes: how to extend the post

The rule for every change: **make contract changes additive.** Add *optional* fields to `BotEvent` and parameters to `BotApi`, ship the bot support first, then turn it on in the website. That way the two repos never have to deploy in lockstep. Existing posts update on their next sync or the hourly cron (or run `/ops/resync`).

**A. Role breakdown (e.g. "Medic 2/2 · Total 4/8")**
- Website: `BotEvent.slots?: { id: string; label: string; filled: number; capacity: number }[]`, and `join(eventId, discordUserId, slotId?)`, which returns `full` per slot. The atomic capacity check applies per slot *and* in total.
- Render: one line per slot plus the total.
- Interaction: replace the single Join button with one button per slot (`v1:join:<eventId>:<slotId>`; up to 5 per row) or, for many roles, a string select menu (`v1:join-select:<eventId>`). Disable full slots. Leave doesn't change.
- Tests: new render snapshots and the per-slot `full` path.

**B. Attendee names**
- Website: `BotEvent.attendees?: string[]`. The website decides which name to show (display name, initials, or opt-in only). Consider asking members for consent first.
- Render: a list, truncated with "+N more" to stay under 2,000 characters. Consider an embed with fields if the post gets long.
- Every signup change already triggers a sync, so names stay current with no extra work.

**C. Other easy additions:** DM reminders before an event (cron + a `listSignups` RPC); a waitlist status (`waitlisted` in `JoinResult`, plus a render line).

---

## 12. Stretch goal: announcements (ideas only)

Announcements are handwritten **markdown**. Discord renders most of it as-is: bold, italics, lists, links, `#`/`##`/`###` headings, code. It does **not** render tables, inline images or HTML. Posts over 2,000 characters (4,096 in an embed) need splitting, or truncating with a "read more" link.

- **A. Website as source of truth (simplest):** a website announcements editor with a "Post to Discord" checkbox. It reuses the event pipeline: `BotSync.announcementChanged(id)` → queue → post/edit/delete in an announcements channel.
- **B. Discord as source, via a message context-menu command:** an admin writes the post in Discord, then right-clicks it → Apps → **Publish to website**. This is an interaction, so it runs on the same Worker without the Gateway. Restrict it with `default_member_permissions` **and** a website check that the linked user is an admin. It's technically an admin action through the bot, so it's a policy decision.
- **C. Discord as source, via polling:** a cron reads new messages in `#announcements` through REST and copies them to the website. It needs the Message Content privileged intent (a toggle for small bots). Updates are delayed by minutes, and edits need diffing.
- **D. Gateway listener:** needs a persistent connection (Durable Object or external host). Not recommended.

The website would need to render Discord-specific syntax for B and C (`<@id>` mentions, custom emoji, attachments).

**Suggested path:** start with A; add B if admins really want to write in Discord.
