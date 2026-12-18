import type { HostLocation } from "../types.ts";
import type { DetectedPane, HostLookup, PaneHost } from "./host.ts";
import { herdrHost } from "./herdr/index.ts";
import { rexHost } from "./rex.ts";

/**
 * Detection order is a policy, not a reading of how hosts nest: the Herdr TUI
 * before the Herdr app before Rex, since a host's variables can be inherited
 * from the one it runs in.
 */
const HOSTS: readonly PaneHost[] = [herdrHost, rexHost];

export { openOutsideAnyHost } from "./herdr/index.ts";

export function currentHost(env: NodeJS.ProcessEnv, pi: { sessionFile?: string }): DetectedPane | undefined {
  for (const host of HOSTS) {
    const detected = host.detect(env, pi);
    if (detected) return detected;
  }
  return undefined;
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
 * Locate every session a host here knows, each host in parallel. A host that
 * throws makes its sessions unavailable, not the roster; never cached.
 */
export async function locateSessions(sessions: readonly HostLookup[]): Promise<Map<string, HostLocation>> {
  const located = await Promise.all(HOSTS.map(async (host) => {
    const mine = sessions.filter((session) => host.kinds.includes(session.pane.kind));
    if (mine.length === 0) return [];
    try {
      return [...await host.locate(mine)];
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      return mine.map((session) => [session.sessionId, {
        status: "unavailable", kind: session.pane.kind, paneId: session.pane.id, reason: "command_failed", detail,
      }] as const);
    }
  }));
  return new Map(located.flat());
}
