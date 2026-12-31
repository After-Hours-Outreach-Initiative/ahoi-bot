import type { BotEnv } from "../env";

const API = "https://discord.com/api/v10";
const USER_AGENT =
  "DiscordBot (https://github.com/After-Hours-Outreach-Initiative/ahoi-bot, 1.0)";

export class DiscordError extends Error {
  constructor(
    public status: number,
    public retryAfter: number | undefined,
    detail: string,
  ) {
    super(`Discord ${status}: ${detail}`);
  }
}

type DiscordEnv = Pick<BotEnv, "DISCORD_BOT_TOKEN">;

async function call(
  env: DiscordEnv | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = { "User-Agent": USER_AGENT };
  // Interaction webhooks are authorized by their token in the path.
  if (env) headers.Authorization = `Bot ${env.DISCORD_BOT_TOKEN}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(API + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.ok) return response;
  let retryAfter: number | undefined;
  let detail = "";
  try {
    const data = (await response.json()) as {
      retry_after?: number;
      message?: string;
    };
    retryAfter = data.retry_after;
    detail = data.message ?? "";
  } catch {
    // Body is not JSON; the status is enough.
  }
  if (response.status === 429 && retryAfter === undefined)
    retryAfter = Number(response.headers.get("Retry-After")) || 1;
  throw new DiscordError(response.status, retryAfter, detail);
}

export interface ChannelMessage {
  id: string;
  author: { id: string };
}

/** Newest first. */
export async function listMessages(
  env: DiscordEnv,
  channelId: string,
  limit: number,
) {
  const response = await call(
    env,
    "GET",
    `/channels/${channelId}/messages?limit=${limit}`,
  );
  return (await response.json()) as ChannelMessage[];
}

export async function postMessage(
  env: DiscordEnv,
  channelId: string,
  payload: unknown,
) {
  const response = await call(
    env,
    "POST",
    `/channels/${channelId}/messages`,
    payload,
  );
  return ((await response.json()) as { id: string }).id;
}

export async function editMessage(
  env: DiscordEnv,
  channelId: string,
  messageId: string,
  payload: unknown,
) {
  await call(
    env,
    "PATCH",
    `/channels/${channelId}/messages/${messageId}`,
    payload,
  );
}

export async function deleteMessage(
  env: DiscordEnv,
  channelId: string,
  messageId: string,
) {
  try {
    await call(env, "DELETE", `/channels/${channelId}/messages/${messageId}`);
  } catch (error) {
    if (!(error instanceof DiscordError && error.status === 404)) throw error;
  }
}

/** Edit the bot's reply to an interaction. Valid for 15 minutes. */
export async function editOriginal(
  applicationId: string,
  interactionToken: string,
  payload: unknown,
) {
  await call(
    null,
    "PATCH",
    `/webhooks/${applicationId}/${interactionToken}/messages/@original`,
    payload,
  );
}
