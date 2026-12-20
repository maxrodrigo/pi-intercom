import type { HostLocation } from "../types.ts";
import type { DetectedPane, HostLookup, PaneHost, ProjectLaunch } from "./host.ts";
import { herdrHost, openOutsideAnyHost } from "./herdr/index.ts";
import { rexHost } from "./rex/index.ts";

/** Reason for a location an adapter failed to give because it threw: a bug in that adapter. */
export const HOST_ERROR = "host_error";

/**
 * The hosts pi-intercom knows, in detection order, and what the rest of
 * pi-intercom asks of them. The one place adapters are wired in.
 */
export function createHostRegistry(hosts: readonly PaneHost[], outsideAnyHost: (launch: ProjectLaunch) => Promise<string>) {
  const hostFor = (kind: string): PaneHost | undefined => hosts.find((host) => host.kinds.includes(kind));
  return {
    currentHost(env: NodeJS.ProcessEnv, pi: { sessionFile?: string }): DetectedPane | undefined {
      for (const host of hosts) {
        const detected = host.detect(env, pi);
        if (detected) return detected;
      }
      return undefined;
    },

    /** Open a project pane from the host this process runs in, or outside any host. Returns the new pane's ID. */
    openPane(env: NodeJS.ProcessEnv, launch: ProjectLaunch): Promise<string> {
      for (const host of hosts) {
        const detected = host.detect(env, {});
        if (detected) return host.open(detected.pane, launch);
      }
      return outsideAnyHost(launch);
    },

    /** A kind from a newer or unknown peer is shown as it is. */
    hostName: (kind: string): string => hostFor(kind)?.name ?? kind,

    shortHostId: (kind: string, id: string): string => hostFor(kind)?.shortId?.(id) ?? id,

    /**
     * Locate every session a host here knows, each host in parallel; a kind
     * no host here registers gets no location. Never cached. An adapter
     * reports its failures as unavailable locations; one that throws instead
     * has a bug, which becomes a host_error location for its sessions, with
     * the error as its detail, so the roster still answers and the bug shows
     * where locations are read.
     */
    async locateSessions(sessions: readonly HostLookup[]): Promise<Map<string, HostLocation>> {
      const located = await Promise.all(hosts.map(async (host) => {
        const mine = sessions.filter((session) => host.kinds.includes(session.pane.kind));
        if (mine.length === 0) return [];
        try {
          return [...await host.locate(mine)];
        } catch (cause) {
          console.error(`pi-intercom: ${host.name} failed to locate sessions:`, cause);
          const detail = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
          return mine.map((session) => [session.sessionId, {
            status: "unavailable", kind: session.pane.kind, paneId: session.pane.id, reason: HOST_ERROR, detail,
          }] as const);
        }
      }));
      return new Map(located.flat());
    },
  };
}

/**
 * Detection order is a policy, not a reading of how hosts nest: the Herdr TUI
 * before the Herdr app before Rex, since a host's variables can be inherited
 * from the one it runs in. Outside any host, a pane opens as the Herdr TUI
 * would, as upstream always did.
 */
export const { currentHost, openPane, hostName, shortHostId, locateSessions } = createHostRegistry([herdrHost, rexHost], openOutsideAnyHost);
