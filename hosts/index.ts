import type { HostLocation } from "../types.ts";
import type { DetectedPane, HostLookup, PaneHost, ProjectLaunch } from "./host.ts";
import { herdrHost, openOutsideAnyHost } from "./herdr/index.ts";
import { rexHost } from "./rex.ts";

/**
 * Detection order is a policy, not a reading of how hosts nest: the Herdr TUI
 * before the Herdr app before Rex, since a host's variables can be inherited
 * from the one it runs in.
 */
const HOSTS: readonly PaneHost[] = [herdrHost, rexHost];

export function currentHost(env: NodeJS.ProcessEnv, pi: { sessionFile?: string }): DetectedPane | undefined {
  for (const host of HOSTS) {
    const detected = host.detect(env, pi);
    if (detected) return detected;
  }
  return undefined;
}

/** Open a project pane from the host this process runs in; outside any host, as the Herdr TUI would, as upstream always did. Returns the new pane's ID. */
export function openPane(env: NodeJS.ProcessEnv, launch: ProjectLaunch): Promise<string> {
  for (const host of HOSTS) {
    const detected = host.detect(env, {});
    if (detected) return host.open(detected.pane, launch);
  }
  return openOutsideAnyHost(launch);
}

/** The host that registers `kind`, or undefined for a kind from a newer or unknown peer. */
export function hostFor(kind: string): PaneHost | undefined {
  return HOSTS.find((host) => host.kinds.includes(kind));
}

export function hostName(kind: string): string {
  return hostFor(kind)?.name ?? kind;
}

export function shortHostId(kind: string, id: string): string {
  return hostFor(kind)?.shortId?.(id) ?? id;
}

/**
 * Locate every session a host here knows, each host in parallel; a kind no
 * host here registers gets no location. Never cached. A host reports its
 * failures as unavailable locations, so this doesn't reject.
 */
export async function locateSessions(sessions: readonly HostLookup[]): Promise<Map<string, HostLocation>> {
  const located = await Promise.all(HOSTS.map(async (host) => {
    const mine = sessions.filter((session) => host.kinds.includes(session.pane.kind));
    return mine.length === 0 ? [] : [...await host.locate(mine)];
  }));
  return new Map(located.flat());
}
