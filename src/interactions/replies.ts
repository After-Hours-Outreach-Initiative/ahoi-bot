import type { SignupResult } from "../contract";
import type { ButtonAction } from "../discord/components";
import { heldNames, patrolButtons, patrolLine } from "../render/patrol";
import type { Reply } from "./respond";

const closedReasons = {
  join: {
    open: "Sign-ups for this patrol are closed.",
    scheduled: "Sign-ups for this patrol aren't open.",
    started: "This patrol has already started, so sign-ups are closed.",
    previous: "This patrol has ended.",
    cancelled: "This patrol was cancelled.",
  },
  leave: {
    open: "It's too late to leave this patrol here. Please contact an organizer.",
    scheduled:
      "It's too late to leave this patrol here. Please contact an organizer.",
    started:
      "This patrol has already started, so it's too late to leave. Please contact an organizer.",
    previous: "This patrol has ended.",
    cancelled: "This patrol was cancelled, so there's nothing to leave.",
  },
} as const;

/** What the person who clicked sees. Every reply names the patrol. */
export function signupReply(
  action: ButtonAction,
  patrolId: string,
  result: SignupResult,
): Reply {
  const { patrol, message, url } = result;
  const reply = (text: string, extra: Omit<Reply, "content"> = {}): Reply => ({
    content: patrol ? `${text}\n${patrolLine(patrol)}` : text,
    ...extra,
  });
  const undo = (other: ButtonAction) => ({
    components: patrolButtons(patrolId, other),
  });
  switch (result.status) {
    case "joined":
      return reply("✅ You're signed up. See you there!", undo("leave"));
    case "already_joined":
      return reply("You're already signed up for this patrol.", undo("leave"));
    case "left":
      return reply("No worries, thanks for letting us know!", undo("join"));
    case "not_joined":
      return reply(
        "You're not on this patrol.",
        patrol?.state === "open" ? undo("join") : {},
      );
    // A limit an organizer is about to lower can refuse people before the
    // counts reach it, so only quote numbers that explain the answer.
    case "full":
      return reply(
        patrol && patrol.signedUp >= patrol.spots
          ? `This patrol is full (${patrol.signedUp} / ${patrol.spots}).`
          : (message ?? "This patrol is full."),
      );
    case "new_volunteers_full":
      return reply(
        patrol && patrol.newVolunteers.signedUp >= patrol.newVolunteers.max
          ? `All ${patrol.newVolunteers.max} new volunteer spots on this patrol are taken. Try another upcoming patrol.`
          : "The new volunteer spots on this patrol are taken. Try another upcoming patrol.",
      );
    case "held":
      return reply(
        patrol?.heldFor.length
          ? `The remaining spots are held for ${heldNames(patrol.heldFor)}.`
          : (message ?? "The remaining spots are held for other volunteers."),
      );
    case "closed":
      return reply(
        patrol
          ? closedReasons[action][patrol.state]
          : "Sign-ups for this patrol are closed.",
      );
    case "not_found":
      return { content: "This patrol no longer exists." };
    case "not_linked":
      return reply(
        "Connect your AHOI account first. You only need to do this once.",
        url ? { link: { label: "Connect your AHOI account", url } } : {},
      );
    case "sign_in_required":
      return reply(
        "Your AHOI login has expired. Log in, then click again.",
        url ? { link: { label: "Log in", url } } : {},
      );
    default:
      // "not_allowed", or a reason added to the website before the bot knew it.
      return reply(
        message ??
          (action === "join"
            ? "You can't sign up for this patrol. Please contact an organizer."
            : "You can't leave this patrol here. Please contact an organizer."),
      );
  }
}
