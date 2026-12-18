import type { ProjectPlacement } from "./config.ts";
import { resolveHerdrLocations } from "./hosts/herdr/location.ts";
import { currentHerdrHost, openHerdrAppPane, openHerdrTuiPane } from "./hosts/herdr/panes.ts";
import type { ProjectPaneLaunch } from "./project-agent.ts";
import { rexHost } from "./rex-host.ts";
import type { HerdrLocation, HostKind, HostLocation, HostPane, SessionInfo } from "./types.ts";

export interface OpenProjectPaneInput {
  cwd: string;
  focus?: boolean;
  /** The Herdr TUI always splits. */
  placement?: ProjectPlacement;
  signal?: AbortSignal;
}

/** A multiplexer pi-intercom can open project panes in and locate sessions in. */
export interface PaneHost {
  kinds: readonly HostKind[];
  /** The pane this process runs in, if this host runs it. */
  detect(env: NodeJS.ProcessEnv): HostPane | undefined;
  /** Open a pane beside `pane` in the project folder and start Pi in it. */
  openProjectPane(pane: HostPane, input: OpenProjectPaneInput): Promise<ProjectPaneLaunch>;
  /** Live locations of sessions in this host's panes, keyed by session ID. A failure is an unavailable location. */
  resolveLocations(sessions: SessionInfo[], options: { sessionPaths: ReadonlyMap<string, string> }): Promise<Map<string, HostLocation>>;
}

export const HOST_NAMES: Record<HostKind, string> = { "herdr-tui": "Herdr", "herdr-app": "Herdr", rex: "Rex" };

function isHerdr(kind: HostKind): boolean {
  return kind === "herdr-tui" || kind === "herdr-app";
}

function fromHerdrLocation(kind: HostKind, location: HerdrLocation | undefined): HostLocation | undefined {
  return location && location.status !== "not_hosted" ? { ...location, kind } : undefined;
}

const herdrHost: PaneHost = {
  kinds: ["herdr-tui", "herdr-app"],
  detect: (env) => {
    const host = currentHerdrHost(env);
    if (!host) return undefined;
    return host.kind === "tui" ? { kind: "herdr-tui", id: host.paneId } : { kind: "herdr-app", id: host.terminalId };
  },
  openProjectPane: (pane, input) => pane.kind === "herdr-app"
    ? openHerdrAppPane({ ...input, terminalId: pane.id })
    : openHerdrTuiPane(input),
  resolveLocations: async (sessions, options) => {
    const resolved = await resolveHerdrLocations(sessions, options);
    return new Map(resolved.flatMap((session) => {
      const location = session.hostPane && fromHerdrLocation(session.hostPane.kind, session.herdrLocation);
      return location ? [[session.id, location] as const] : [];
    }));
  },
};

/**
 * Innermost first. The Herdr TUI runs inside a Herdr app terminal, and Herdr
 * inside a Rex block: Rex starts each terminal from the login shell's
 * environment, so Herdr variables beside REX_BLOCK come from Herdr.
 */
const HOSTS: readonly PaneHost[] = [herdrHost, rexHost];

export function currentHostPane(env: NodeJS.ProcessEnv = process.env): HostPane | undefined {
  for (const host of HOSTS) {
    const pane = host.detect(env);
    if (pane) return pane;
  }
  return undefined;
}

/** Open a Pi pane for a project in whichever host runs this session. */
export async function openProjectPane(input: OpenProjectPaneInput): Promise<ProjectPaneLaunch> {
  const pane = currentHostPane();
  // Outside every host, the Herdr TUI path reports that Herdr is missing, as before hosts existed.
  if (!pane) return openHerdrTuiPane(input);
  return HOSTS.find((host) => host.kinds.includes(pane.kind))!.openProjectPane(pane, input);
}

/** Resolve every hosted session, each host in parallel. Never rejects and never caches. */
export async function resolveHostLocations(sessions: SessionInfo[], options: { sessionPaths: ReadonlyMap<string, string> }): Promise<Map<string, HostLocation>> {
  const located = await Promise.all(HOSTS.map(async (host) => {
    const hosted = sessions.filter((session) => session.hostPane && host.kinds.includes(session.hostPane.kind));
    if (hosted.length === 0) return [];
    try {
      return [...await host.resolveLocations(hosted, options)];
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      return hosted.map((session) => [session.id, {
        status: "unavailable", kind: session.hostPane!.kind, paneId: session.hostPane!.id, reason: "command_failed", detail,
      }] as const);
    }
  }));
  return new Map(located.flat());
}

/** The older Herdr fields for a pane, still sent so older brokers and clients keep working. */
export function herdrAliases(pane: HostPane | undefined): { herdrPaneId?: string; herdrTerminalId?: string } {
  if (pane?.kind === "herdr-tui") return { herdrPaneId: pane.id };
  if (pane?.kind === "herdr-app") return { herdrTerminalId: pane.id };
  return {};
}

/** A session's pane, read from the older Herdr fields when an older client or broker sent only those. */
export function hostPaneOf(session: Pick<SessionInfo, "hostPane" | "herdrPaneId" | "herdrTerminalId">): HostPane | undefined {
  if (session.hostPane) return session.hostPane;
  if (session.herdrPaneId) return { kind: "herdr-tui", id: session.herdrPaneId };
  if (session.herdrTerminalId) return { kind: "herdr-app", id: session.herdrTerminalId };
  return undefined;
}

/**
 * Add each session's hostLocation, and herdrLocation for older clients: a
 * Herdr pane's location, or not_hosted for every other session once any
 * session in the list is in a Herdr pane, as before hosts existed.
 */
export function withLocations(sessions: SessionInfo[], locations: ReadonlyMap<string, HostLocation>): SessionInfo[] {
  const anyHerdr = sessions.some((session) => session.hostPane && isHerdr(session.hostPane.kind));
  return sessions.map((session) => {
    const hostLocation = locations.get(session.id);
    const located = hostLocation ? { ...session, hostLocation } : session;
    if (!anyHerdr) return located;
    if (!hostLocation || !isHerdr(hostLocation.kind)) return { ...located, herdrLocation: { status: "not_hosted" } };
    const { kind: _kind, ...herdrLocation } = hostLocation;
    return { ...located, herdrLocation: herdrLocation as HerdrLocation };
  });
}

/** A session's live location from either a current broker or an older one that sends only herdrLocation. */
export function sessionLocation(session: SessionInfo): HostLocation | undefined {
  if (session.hostLocation) return session.hostLocation;
  const pane = hostPaneOf(session);
  return pane ? fromHerdrLocation(pane.kind, session.herdrLocation) : undefined;
}
