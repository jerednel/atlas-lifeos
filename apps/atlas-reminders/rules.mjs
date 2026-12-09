// What goes where: shared by sync.mjs and process.mjs so both agree on lists, tags and suggestions.
// Reminders lists are the GTD stages; areas (workstreams) are tags, which a script can't set, so each
// reminder's notes carry the area as a #hashtag line for the user to apply by hand (and for search to find).

/** Board GTD stage -> Reminders list. Anything else (someday, reference, review) has no reminder. */
export const LIST_OF_GTD = { inbox: "Inbox", next: "Next", waiting: "Waiting" };
export const GTD_OF_LIST = { Inbox: "inbox", Next: "next", Waiting: "waiting" };

const TAG_OF_WORKSTREAM = {
  "Work/Projects": "#Projects", Work: "#Work",
  Career: "#Career", Family: "#Family", Travel: "#Travel",
};

/**
 * Names the tag that matches an action's area.
 *
 * Args:
 *   a: A board action.
 * Returns:
 *   The hashtag, or "" if the action has no known area.
 */
export const tagFor = (a) => TAG_OF_WORKSTREAM[a.workstream] || "";

/**
 * Picks the Reminders list an action belongs in.
 *
 * Args:
 *   a: A board action.
 * Returns:
 *   The list name ("Reminders", the default list, if the stage has no list).
 */
export const listFor = (a) => LIST_OF_GTD[a.gtd] || "Reminders";

/**
 * Suggests where an unprocessed item should go: Waiting if it waits on someone, otherwise Next.
 *
 * Args:
 *   a: A board action.
 * Returns:
 *   "Next" or "Waiting".
 */
export const suggestFor = (a) => (a.waiting_on ? "Waiting" : "Next");

/**
 * Decides whether an action should have a reminder: all of the user's own open items (Inbox, Next, Waiting).
 * Someday, Reference, Review and Done stay on the board, as do other people's actions.
 *
 * Args:
 *   a: A board action.
 * Returns:
 *   True if it should be in Reminders.
 */
export const isEligible = (a) => Boolean(a.mine) && Boolean(LIST_OF_GTD[a.gtd]);

/**
 * Builds the Reminders notes text: for an unprocessed item a "Suggest: Next · #Area" line, otherwise just the
 * area tag; then the board notes, who it waits on, the Jira ticket and the source meeting; then the
 * [atlas:<id>] marker that links the reminder to its action.
 *
 * Args:
 *   a: A board action.
 * Returns:
 *   The notes string.
 */
export function composeBody(a) {
  const tag = tagFor(a);
  const lines = [];
  if (a.gtd === "inbox") lines.push(`Suggest: ${suggestFor(a)}${tag ? ` · ${tag}` : ""}`);
  else if (tag) lines.push(tag);
  if (a.notes?.trim()) lines.push(a.notes.trim());
  if (a.waiting_on) lines.push(`Waiting on: ${a.waiting_on}`);
  if (a.jira?.key) lines.push(`Jira: ${a.jira.key}${a.jira.status ? ` (${a.jira.status})` : ""}`);
  if (a.source?.type !== "manual" && a.source?.title) lines.push(`From: ${a.source.title}${a.source.date ? `, ${a.source.date}` : ""}`);
  return `${lines.join("\n")}${lines.length ? "\n\n" : ""}[atlas:${a.id}]`;
}

/**
 * Turns a phone-side list move into a board patch: moving a reminder between Inbox, Next and Waiting
 * changes the action's GTD stage. Moves into any other list mean nothing to the board.
 *
 * Args:
 *   list: The list the reminder is in now.
 * Returns:
 *   A patch for applyUserPatch (possibly empty).
 */
export const patchFromList = (list) => (GTD_OF_LIST[list] ? { gtd: GTD_OF_LIST[list] } : {});
