import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside workerd with local-only bindings. The website service
// binding is not configured here: tests pass a fake BotApi as env.WEBSITE.
export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      miniflare: {
        compatibilityDate: "2026-11-01",
        d1Databases: ["DB"],
        queueProducers: { SYNC_QUEUE: "ahoi-bot-sync" },
        bindings: {
          DISCORD_APPLICATION_ID: "100000000000000000",
          DISCORD_GUILD_ID: "200000000000000000",
          DISCORD_EVENTS_CHANNEL_ID: "300000000000000000",
          DISCORD_PUBLIC_KEY: "0".repeat(64),
          DISCORD_BOT_TOKEN: "test-bot-token",
          OPS_TOKEN: "test-ops-token",
          WEBSITE_URL: "https://afterhoursoutreach.ca",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    // discord-api-types is CommonJS; pre-bundle it so its enums load in workerd.
    deps: {
      optimizer: { ssr: { enabled: true, include: ["discord-api-types/v10"] } },
    },
    setupFiles: ["test/setup.ts"],
    provide: { migrations: await readD1Migrations("./migrations") },
  },
});
