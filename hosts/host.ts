import type { ProjectPlacement } from "../config.ts";
import type { HostLocation, HostPane } from "../types.ts";

// Adapters take these from here, so they import nothing else of pi-intercom's.
export type { HostLocation, HostPane, ProjectPlacement };
export { sameCwd } from "../cwd.ts";

/** What a host found about the process it runs: its pane, and data only the broker sees. */
export interface DetectedPane {
  pane: HostPane;
  /** The Pi session file, for a host that joins its panes on it. Never in the public roster. */
  sessionFile?: string;
}

/** What `project-agent.ts` settled before any host opens a pane. */
export interface ProjectLaunch {
  projectRoot: string;
  command: string;
  placement: ProjectPlacement;
  focus: boolean;
  signal?: AbortSignal;
}

/** One session whose live place a host is asked for. */
export interface HostLookup {
  sessionId: string;
  pane: HostPane;
  sessionFile?: string;
}

/**
 * A multiplexer pi-intercom can open project panes in and locate sessions in.
 * An adapter imports this file, `cli.ts` and Node, nothing else of pi-intercom's.
 */
export interface PaneHost {
  /** The `hostPane.kind` values this host registers; the first is its own. */
  kinds: readonly string[];
  /** Its name, as people know it. */
  name: string;
  /** A shorter form of one of its IDs, for views too narrow for the full one. */
  shortId?(id: string): string;
  /** The pane this process runs in, if this host runs it. */
  detect(env: NodeJS.ProcessEnv, pi: { sessionFile?: string }): DetectedPane | undefined;
  /** Open a pane for the project beside `from`, start the command in it, and return the new pane's ID. */
  open(from: HostPane, launch: ProjectLaunch): Promise<string>;
  /** One live location per session given, keyed by session ID; a failure is an unavailable location, for that session only. */
  locate(sessions: readonly HostLookup[]): Promise<ReadonlyMap<string, HostLocation>>;
}
