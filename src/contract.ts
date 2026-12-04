/**
 * The RPC contract between this bot and the website Worker.
 *
 * The website implements `BotApi` as a named WorkerEntrypoint; the mock in
 * `mock/` implements the same interface for local testing. Keep both sides in
 * sync, and make every change additive: new fields optional, bot support
 * shipped before the website relies on it.
 */

/**
 * - open: accepting signups
 * - full: no spots left
 * - closed: upcoming, but signups are closed
 * - cancelled: called off
 * - ended: already started or over
 */
export type EventStatus = "open" | "full" | "closed" | "cancelled" | "ended";

/** One line of the per-role breakdown, e.g. "Medics 1 / 2". */
export interface BotEventGroup {
  label: string;
  filled: number;
  capacity: number;
}

export interface BotEvent {
  id: string;
  /** Heading for the post. The bot uses "Patrol" when absent. */
  title?: string;
  /** ISO 8601. */
  startsAt: string;
  location?: { name: string; url?: string };
  capacity: number;
  signupCount: number;
  /** Optional per-role breakdown shown under the total. The website picks labels. */
  groups?: BotEventGroup[];
  status: EventStatus;
  /** Event page on the website. */
  url: string;
}

/**
 * `message` is a human-readable reason from the website, shown to the member.
 * `url` is where the member can fix the problem (link Discord, sign in).
 */
export interface JoinResult {
  status:
    | "joined"
    | "already_joined"
    | "full"
    | "closed"
    | "not_linked"
    | "sign_in_required"
    | "not_allowed"
    | "not_found";
  message?: string;
  url?: string;
}

export interface LeaveResult {
  status:
    | "left"
    | "not_joined"
    | "locked"
    | "not_linked"
    | "sign_in_required"
    | "not_found";
  message?: string;
  url?: string;
}

/** Methods the website exposes to the bot. Not a general admin API. */
export interface BotApi {
  /** null when the event is deleted or hidden: the bot removes its post. */
  getEvent(eventId: string): Promise<BotEvent | null>;
  /** Every event that should have a post now: visible upcoming events and
   * those that ended in the last ~2 days. Polled every minute. */
  listEvents(): Promise<BotEvent[]>;
  join(eventId: string, discordUserId: string): Promise<JoinResult>;
  leave(eventId: string, discordUserId: string): Promise<LeaveResult>;
}

export type SyncReason = "created" | "updated" | "deleted" | "signups";

/** Body of each message on the sync queue. */
export interface SyncMessage {
  eventId: string;
  /** Set by reconcile when the event dropped out of the website's list. */
  retire?: boolean;
}
