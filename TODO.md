# TODO

The agreed plan and launch checklist are in
`discord-bot-integration_2026-12-27.md`, one folder above this repo.
[deployment.md](deployment.md) has the commands.

## Where we left off (2026-12-30)

The bot is built to that plan and tested against `mock/`, a fake website. This
version has not run against real Discord yet, and nothing is deployed.

- [ ] Try it on the test server with the mock (deployment.md Part A).
- [ ] Adjust wording and layout after trying it.
- [ ] Website release 1, then deploy the bot, then website release 2
      (deployment.md Part B).
- [ ] Pilot with organizers, then open the channel to members.
- [ ] Optional: deploy from CI on `main` (deployment.md B8).

## Later

- [ ] Reminders, drop-out and medic shortage alerts, cancellation DMs.
- [ ] My patrols, waitlist, a one-time ping per patrol.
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
