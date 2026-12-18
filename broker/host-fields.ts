import type { DetectedPane } from "../hosts/host.ts";
import type { HerdrLocation, HostLocation, HostPane, SessionInfo, SessionRegistration } from "../types.ts";

/*
 * The hosted pane on the wire: the generic hostPane and hostLocation, and the
 * older Herdr fields, still sent and read so older and newer pi-intercom
 * versions share one broker. This is the one place that translates between them.
 */

// The reasons an older peer's validator accepts in herdrLocation; any other fails its whole roster.
const OLDER_REASONS = new Set(["herdr_unavailable", "unsupported", "command_failed", "pane_missing", "invalid_response"]);

/** A Herdr hostLocation in the older field's shape and reasons. */
function toHerdrLocation(location: HostLocation): HerdrLocation {
  const { kind: _kind, ...rest } = location;
  if (rest.status === "unavailable" && !OLDER_REASONS.has(rest.reason)) return { ...rest, reason: "command_failed" } as HerdrLocation;
  return rest as HerdrLocation;
}

function isHerdr(kind: string): boolean {
  return kind === "herdr-tui" || kind === "herdr-app";
}

/** Only the kind and ID, so nothing else a client put in hostPane reaches the public roster. */
function publicPane(pane: HostPane): HostPane {
  return { kind: pane.kind, id: pane.id };
}

/** The older Herdr fields for a pane. */
function herdrAliases(pane: HostPane): Pick<SessionInfo, "herdrPaneId" | "herdrTerminalId"> {
  if (pane.kind === "herdr-tui") return { herdrPaneId: pane.id };
  if (pane.kind === "herdr-app") return { herdrTerminalId: pane.id };
  return {};
}

/** What a client registers for the pane it runs in: both field sets, and the session file only the broker reads. */
export function registrationHostFields(detected: DetectedPane | undefined): Pick<SessionRegistration, "hostPane" | "herdrPaneId" | "herdrTerminalId" | "herdrSessionPath"> {
  if (!detected) return {};
  return {
    hostPane: publicPane(detected.pane),
    ...herdrAliases(detected.pane),
    ...(detected.sessionFile ? { herdrSessionPath: detected.sessionFile } : {}),
  };
}

/** A pane from either field set; an older client sends only the Herdr ones. The TUI wins, as it does in detection. */
function paneOf(session: Pick<SessionInfo, "hostPane" | "herdrPaneId" | "herdrTerminalId">): HostPane | undefined {
  if (session.hostPane) return publicPane(session.hostPane);
  if (session.herdrPaneId) return { kind: "herdr-tui", id: session.herdrPaneId };
  if (session.herdrTerminalId) return { kind: "herdr-app", id: session.herdrTerminalId };
  return undefined;
}

/** The session file a client registered, which only the broker reads, under the older field's name. */
export function registeredSessionFile(registration: SessionRegistration): string | undefined {
  return registration.herdrSessionPath;
}

/** "not under Herdr", for a session an older-rule roster marks not_hosted and no host locates. */
export function notHostedNote(session: SessionInfo): string | undefined {
  return !session.hostLocation && session.herdrLocation?.status === "not_hosted" ? "not under Herdr" : undefined;
}

/** The pane fields the broker publishes for a registration: both field sets, never the session file. */
export function publishedHostFields(registration: SessionRegistration): Pick<SessionInfo, "hostPane" | "herdrPaneId" | "herdrTerminalId"> {
  const pane = paneOf(registration);
  return pane ? { hostPane: pane, ...herdrAliases(pane) } : {};
}

/**
 * Add each session's hostLocation, and herdrLocation for older clients: a
 * Herdr pane's location, or not_hosted for every other session once any
 * session in the list is in a Herdr pane, as upstream always did.
 */
export function withLocations(sessions: SessionInfo[], locations: ReadonlyMap<string, HostLocation>): SessionInfo[] {
  const anyHerdr = sessions.some((session) => session.hostPane && isHerdr(session.hostPane.kind));
  return sessions.map((session) => {
    const hostLocation = locations.get(session.id);
    const located = hostLocation ? { ...session, hostLocation } : session;
    if (!anyHerdr) return located;
    if (!hostLocation || !isHerdr(hostLocation.kind)) return { ...located, herdrLocation: { status: "not_hosted" } };
    return { ...located, herdrLocation: toHerdrLocation(hostLocation) };
  });
}

/** A roster as a newer client reads it: hostPane and hostLocation filled in from an older broker's Herdr fields. */
export function normalizeRoster(sessions: SessionInfo[]): SessionInfo[] {
  return sessions.map((session) => {
    const hostPane = paneOf(session);
    if (!hostPane) return session;
    const fromHerdr = session.herdrLocation && session.herdrLocation.status !== "not_hosted"
      ? { ...session.herdrLocation, kind: hostPane.kind }
      : undefined;
    const hostLocation = session.hostLocation ?? fromHerdr;
    return { ...session, hostPane, ...(hostLocation ? { hostLocation } : {}) };
  });
}
