# TODO

A high-level checklist of what's left. [dev_plan.md](dev_plan.md) is the
original design; where the bot deliberately differs from it, AGENTS.md says so.
[deployment.md](deployment.md) has the commands.

## Where we left off (2026-11-30)

- The bot is fully built and tested (44 tests) against `mock/`, a fake
  website. It ran end to end locally with dummy credentials. It has **not** yet
  run against real Discord.
- **Next step (person):** create the Discord app and test server, then try the
  mock demo on the test server (deployment.md Part A).
- **Next step (code), after the demo:** the website side, in the
  `afterhoursoutreach.ca` repo (section 3 below). Nothing has been changed
  there yet. Log each change in [main_site_changes.md](main_site_changes.md).
- Decisions already made: reuse the website's existing Discord OAuth link
  (not the plan's token flow), show per-role counts now, poll the website every
  minute instead of a website hook, keep website changes minimal, test against
  the production website with "TEST – ignore" events for now.
- Nothing in this repo is committed yet.

## 1. Accounts and setup (no code)

- [ ] Create the Discord application and bot (deployment.md A2).
- [ ] Test Discord server with `#patrol-announcements`, bot invited
      (deployment.md A3).
- [ ] Try the bot with mock data (deployment.md A4 to A6).
- [ ] For the real deploy: fill in the Discord IDs in `wrangler.jsonc`,
      create the D1 database and queues, set the two secrets, deploy, set the
      Interactions Endpoint URL (deployment.md B4, B5).

## 2. Bot (this repo)

Done: rendering with per-role breakdown, Discord REST wrapper with rate-limit
handling, queue consumer (post / edit / re-post / delete), one-minute polling
and `POST /ops/resync`, Join, Leave with confirmation, "not linked" and
"sign in again" replies, mock website for local testing, tests.

- [ ] Adjust wording and layout after trying it on the test server.

## 3. Website (afterhoursoutreach.ca repo)

Record each change in [main_site_changes.md](main_site_changes.md).

- [ ] **`BotApi` entrypoint** exported from `src/worker.ts`: `getEvent`,
      `listEvents`, `join`, `leave` (see `src/contract.ts`). A thin wrapper
      around the existing event and signup code (`findEvent`, `changeSignup`,
      `storedActor`), so the website's own rules and capacity checks apply.
- [ ] **Turn the Discord connection back on.** The OAuth link and role sync
      exist, but the "Connect Discord" section is commented out in account
      settings. `not_linked` replies need a working link to send people to.
      This is a product decision for whoever paused it (see below).
- [ ] **Local development simulation** of `BotApi`, as the website's own rules
      require for external integrations, excluded from production and
      preview builds.

## 4. Test and launch

- [ ] Manual checklist on the test server against the production website,
      using "TEST – ignore" events (dev_plan.md §9.2).
- [ ] Go-live on the real server, channel restricted to the Volunteer role
      (deployment.md B7).
- [ ] Optional: deploy from CI on `main` (deployment.md B8).

## Open questions

- **Re-enabling Discord linking on the website.** Linking also adds members to
  the server and manages their Volunteer, Organizer and Medic roles
  automatically. Turning it back on for the bot turns that on too.
- **Visibility.** The website hides regular patrols from volunteers who aren't
  patrol-approved. In a channel open to the whole Volunteer role, they would
  see them (but Join would still refuse them).
- **Stale sessions.** Signups from Discord need a website sign-in within the
  last 30 days, because the website re-checks a live session on every signup.

## 5. Later

- [ ] Attendee names on posts (§11 B).
- [ ] Reminders before an event, waitlist (§11 C).
- [ ] Instant website → bot updates through `BotSync.eventChanged`, if the
      one-minute poll ever feels slow.
- [ ] Announcements (§12).
- [ ] Staging environment (below).

## Future: a staging setup

For now we test against the production website, which is fine for a small
group. A more careful setup later would run a full second copy of both
Workers that never touches real members or the real server:

| Piece           | Production                      | Staging                                       |
| --------------- | ------------------------------- | --------------------------------------------- |
| Website Worker  | `afterhoursoutreach-ca`         | `afterhoursoutreach-ca-staging`               |
| Website DB      | `afterhoursoutreach-production` | `afterhoursoutreach-staging` (already exists) |
| Bot Worker      | `ahoi-bot`                      | `ahoi-bot-staging`                            |
| Bot DB / queues | `ahoi-bot`, `ahoi-bot-sync`     | `ahoi-bot-staging`, `ahoi-bot-staging-sync`   |
| Discord app     | production app                  | a second app (one endpoint URL per app)       |
| Discord server  | real server                     | test server                                   |

Why a separately named website Worker: the website's existing preview URLs
are versions of the production Worker, and a service binding can only point
at a deployed Worker, not a preview. So the bot can't bind to a preview.

Rough steps:

1. **Website:** add a `staging` environment to its Wrangler config that
   deploys as its own Worker on the staging database. Keep the existing
   Discord role sync off there, and show sign-in emails on screen as previews
   already do.
2. **Bot:** add an `env.staging` block to `wrangler.jsonc` with its own name,
   D1 database, queues, Discord IDs, and a `WEBSITE` binding to the staging
   website. Deploy with `wrangler deploy --env staging`.
3. **Bindings:** staging website → `ahoi-bot-staging`, staging bot →
   `afterhoursoutreach-ca-staging`. Never cross them with production.
4. **CI:** deploy staging automatically on every push to `main`, and
   production by hand or on a release tag after checking staging.
5. Seed the staging database with sample events (the website already has
   `db:seed:preview` for that).
