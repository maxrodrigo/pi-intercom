import type { HostLocation, HostLookup } from "../host.ts";
import { record, records, runRex, type Reason, type RexResult, type RunRex } from "./client.ts";

function unavailable(blockId: string, reason: Reason, detail: string): HostLocation {
  return { status: "unavailable", kind: "rex", paneId: blockId, reason, detail };
}

/** Where `rex session inspect <block> --json` says a block is; any answer it can't read is invalid for that block only. */
function placeOf(blockId: string, inspected: RexResult, refreshedAt: number): HostLocation {
  if (inspected.ok === false) return unavailable(blockId, inspected.reason, inspected.message);
  const view = record(inspected.data);
  const windows = records(view?.windows);
  if (typeof view?.session_id !== "string" || typeof view.label !== "string" || !windows) {
    return unavailable(blockId, "invalid_response", "rex session inspect omitted the session id, label or windows.");
  }
  const holds = (window: Record<string, unknown>) => (records(window.layers) ?? [])
    .some((layer) => (records(layer.blocks) ?? []).some((block) => block.block_id === blockId));
  const window = windows.find(holds);
  if (!window) return unavailable(blockId, "pane_missing", "The block is not placed in any window of its session.");
  if (typeof window.window_id !== "string" || typeof window.label !== "string") {
    return unavailable(blockId, "invalid_response", "rex session inspect omitted the window id or label.");
  }
  return {
    status: "current",
    kind: "rex",
    workspace: { id: view.session_id, label: view.label },
    tab: { id: window.window_id, label: window.label },
    paneId: blockId,
    refreshedAt,
  };
}

// Every client's heartbeat is a list: lists in flight together share one inspect per block. Nothing is kept after it ends.
const inFlight = new Map<string, Promise<RexResult>>();

function inspect(blockId: string): Promise<RexResult> {
  const pending = inFlight.get(blockId);
  if (pending) return pending;
  // A block's full ID names the session that holds it, and the ID survives
  // moves between windows and sessions, so it is the join key.
  const started = runRex(["session", "inspect", blockId, "--json"], { timeoutMs: 3_000, json: true });
  inFlight.set(blockId, started);
  void started.finally(() => inFlight.delete(blockId));
  return started;
}

/**
 * Locate Rex-hosted sessions against live Rex state, one `rex session
 * inspect` per block. Never cached: the next list sees a move.
 */
export async function locateRex(
  sessions: readonly HostLookup[],
  options: { run?: RunRex; now?: () => number } = {},
): Promise<Map<string, HostLocation>> {
  const refreshedAt = (options.now ?? Date.now)();
  // An injected runner stays isolated, for tests; only the real one shares in-flight inspects.
  const read = options.run
    ? (blockId: string) => options.run!(["session", "inspect", blockId, "--json"], { timeoutMs: 3_000, json: true })
    : inspect;
  const blockIds = [...new Set(sessions.map((session) => session.pane.id))];
  const located = new Map(await Promise.all(blockIds.map(async (blockId) => [blockId, placeOf(blockId, await read(blockId), refreshedAt)] as const)));
  return new Map(sessions.map((session) => [session.sessionId, located.get(session.pane.id)!]));
}
