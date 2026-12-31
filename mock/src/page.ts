import type { MockPatrol as Row } from "./api";

type Member = {
  discord_id: string;
  name: string;
  kind: string;
  access: string;
};

const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ]!,
  );

const kindOptions = (selected = "regular") =>
  [
    ["regular", "Regular volunteer"],
    ["medic", "Medic"],
    ["new", "New volunteer"],
  ]
    .map(
      ([v, l]) =>
        `<option value="${v}"${v === selected ? " selected" : ""}>${l}</option>`,
    )
    .join("");

const accessOptions = (selected = "ok") =>
  [
    ["ok", "Approved, signed in"],
    ["not_approved", "Awaiting approval"],
    ["signed_out", "No recent website sign-in"],
    ["inactive", "Inactive"],
  ]
    .map(
      ([v, l]) =>
        `<option value="${v}"${v === selected ? " selected" : ""}>${l}</option>`,
    )
    .join("");

/** Shared fields for creating and editing an event. Times go through JS (local → ms). */
function eventFields(row?: Row) {
  return `
  <label>Start <input type="datetime-local" data-local-for="starts_at" required></label>
  <input type="hidden" name="starts_at" value="${row?.starts_at ?? ""}">
  <label>Title (optional) <input name="title" value="${esc(row?.title)}" placeholder="Patrol"></label>
  <label>Meeting point <input name="meeting_point" value="${esc(row?.meeting_point ?? "Oppenheimer Park")}" required></label>
  <div class="row">
    <label>Spots <input name="spots" type="number" min="1" value="${row?.spots ?? 12}"></label>
    <label>Medics min <input name="min_medic" type="number" min="0" value="${row?.min_medic ?? 2}"></label>
    <label>New volunteers min <input name="min_new" type="number" min="0" value="${row?.min_new ?? 2}"></label>
    <label>New volunteers max <input name="max_new" type="number" min="0" value="${row?.max_new ?? 4}"></label>
  </div>`;
}

function eventCard(row: Row) {
  const act = (action: string, label: string, extra = "") =>
    `<button name="action" value="${action}" ${extra}>${label}</button>`;
  return `
  <article id="event-${esc(row.id)}" class="card">
    <div class="head">
      <h3>${esc(row.title || "Patrol")} <span class="badge ${row.shown.state}">${row.shown.state}</span>${row.hidden ? ' <span class="badge hidden">hidden</span>' : ""}</h3>
      <time data-ts="${row.starts_at}"></time>
    </div>
    <p>${esc(row.meeting_point)} · <strong>${row.shown.signedUp} / ${row.spots}</strong> signed up
      (medics ${row.shown.medics.signedUp}, min ${row.min_medic}; new volunteers ${row.shown.newVolunteers.signedUp}, min ${row.min_new}, max ${row.max_new})<br>
      <span class="muted">${esc(row.shown.people.map((person) => person.name).join(", "))}</span></p>
    <form method="post" action="/events/${esc(row.id)}" class="actions">
      ${act("toggle-open", row.open ? "Close sign-ups" : "Reopen sign-ups")}
      ${act("toggle-cancelled", row.cancelled ? "Restore" : "Cancel event")}
      ${act("toggle-hidden", row.hidden ? "Unhide" : "Hide")}
      ${act("start-now", "Start now")}
      ${act("pass-cutoff", "Past the cutoff")}
      ${act("end-now", "End now")}
      ${act("delete", "Delete", 'class="danger"')}
    </form>
    <form method="post" action="/events/${esc(row.id)}" class="actions">
      <select name="kind">${kindOptions()}</select>
      ${act("add-fake", "Add fake signup")}
      ${act("remove-fake", "Remove a fake signup")}
    </form>
    <details>
      <summary>Edit details</summary>
      <form method="post" action="/events/${esc(row.id)}" class="stack">
        ${eventFields(row)}
        ${act("save", "Save changes")}
      </form>
    </details>
  </article>`;
}

export function page(events: Row[], members: Member[], linkDiscordId?: string) {
  const body =
    linkDiscordId !== undefined
      ? `
  <h1>Connect Discord (mock)</h1>
  <p>On the real website this is where a member signs in and confirms the link.
     Here you just choose what kind of member this Discord account should be.</p>
  <form method="post" action="/members" class="card stack">
    <label>Discord user ID <input name="discord_id" value="${esc(linkDiscordId)}" required></label>
    <label>Name <input name="name" value="Test V."></label>
    <label>Member type <select name="kind">${kindOptions()}</select></label>
    <label>Account state <select name="access">${accessOptions()}</select></label>
    <button>Link this Discord account</button>
  </form>
  <p>Then go back to Discord and click again. <a href="/">Back to the mock website</a></p>`
      : `
  <h1>Mock website</h1>
  <p>Fake events and members for testing the bot on your Discord test server.
     Changes here refresh the Discord posts within a few seconds.</p>
  <form method="post" class="actions">
    <button formaction="/events/samples">Add sample patrols</button>
    <button formaction="/sync-all">Refresh the channel</button>
  </form>

  <h2>Events</h2>
  ${events.length ? events.map(eventCard).join("") : "<p>No events yet.</p>"}

  <details class="card">
    <summary>New event</summary>
    <form method="post" action="/events" class="stack">${eventFields()}<button>Create event</button></form>
  </details>

  <h2 id="members">Linked Discord accounts</h2>
  <p>Anyone not listed here gets the "Connect Discord" link when they click Join.
     Change a member's state to try the other replies.</p>
  ${members
    .map(
      (m) => `
  <form method="post" action="/members" class="card row">
    <input type="hidden" name="discord_id" value="${esc(m.discord_id)}">
    <label>Name <input name="name" value="${esc(m.name)}"></label>
    <label>Member type <select name="kind">${kindOptions(m.kind)}</select></label>
    <label>Account state <select name="access">${accessOptions(m.access)}</select></label>
    <span class="muted">${esc(m.discord_id)}</span>
    <button>Save</button>
    <button formaction="/members/${esc(m.discord_id)}/delete" class="danger">Unlink</button>
  </form>`,
    )
    .join("")}
  <details class="card">
    <summary>Link an account by ID</summary>
    <form method="post" action="/members" class="stack">
      <label>Discord user ID <input name="discord_id" required></label>
      <label>Name <input name="name" value="Test V."></label>
      <label>Member type <select name="kind">${kindOptions()}</select></label>
      <label>Account state <select name="access">${accessOptions()}</select></label>
      <button>Link</button>
    </form>
  </details>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mock website</title>
<style>
  :root { color-scheme: light dark; --bg: #f7f7f5; --card: #fff; --line: #ddd; --muted: #666; --accent: #2f6f4f; --danger: #a33; }
  @media (prefers-color-scheme: dark) { :root { --bg: #161616; --card: #202020; --line: #333; --muted: #999; --accent: #6fbf8f; --danger: #e77; } }
  body { margin: 0 auto; max-width: 860px; padding: 16px; font: 15px/1.5 system-ui, sans-serif; background: var(--bg); }
  h1 { margin-top: 8px; } h2 { margin-top: 32px; } h3 { margin: 0; font-size: 1.05rem; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; margin: 10px 0; }
  .head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; }
  .actions, .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; margin: 8px 0; }
  .stack { display: grid; gap: 8px; margin-top: 8px; }
  label { display: grid; gap: 2px; font-size: 0.9rem; }
  input, select, button { font: inherit; padding: 5px 8px; border-radius: 6px; border: 1px solid var(--line); background: var(--card); color: inherit; }
  button { cursor: pointer; border-color: var(--accent); }
  button.danger { border-color: var(--danger); color: var(--danger); }
  .badge { font-size: 0.8rem; font-weight: normal; padding: 1px 8px; border-radius: 99px; border: 1px solid var(--line); }
  .badge.open { border-color: var(--accent); color: var(--accent); }
  .badge.cancelled, .badge.started { border-color: var(--danger); color: var(--danger); }
  .muted, time { color: var(--muted); }
  summary { cursor: pointer; }
</style>
</head>
<body>
${body}
<script>
  for (const t of document.querySelectorAll("time[data-ts]"))
    t.textContent = new Date(Number(t.dataset.ts)).toLocaleString([], { dateStyle: "full", timeStyle: "short" });
  const pad = (n) => String(n).padStart(2, "0");
  for (const input of document.querySelectorAll("[data-local-for]")) {
    const hidden = input.form.elements[input.dataset.localFor];
    const ts = Number(hidden.value) || Date.now() + 86400000;
    const d = new Date(ts);
    input.value = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
    const sync = () => { hidden.value = String(new Date(input.value).getTime()); };
    sync();
    input.addEventListener("change", sync);
  }
</script>
</body>
</html>`;
}
