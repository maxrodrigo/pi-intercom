import { basename } from "node:path";
import { runCli } from "./cli.ts";
import type { HostLocation, HostLookup, PaneHost, ProjectPlacement } from "./host.ts";

const REX_MISSING = "Rex's 'rex' command is not on PATH. Install Rex or set REX_BIN.";
// A missing server must fail: an autostarted one is empty and lacks the caller's block.
const NO_AUTOSTART = "--autostart=false";

type Reason = "rex_unavailable" | "pane_missing" | "command_failed" | "invalid_response";

/** What one `rex` call came to: its parsed JSON when asked for, or why it failed. */
export type RexResult = { ok: true; data: unknown } | { ok: false; reason: Reason; message: string };

export type RunRex = (args: string[], options: { timeoutMs: number; signal?: AbortSignal; json: boolean }) => Promise<RexResult>;

/** Run `rex` (or REX_BIN) without starting a server, and read its answer. */
export const runRex: RunRex = async (args, options) => {
  const outcome = await runCli(process.env.REX_BIN?.trim() || "rex", [NO_AUTOSTART, ...args], options);
  const command = `Rex command '${args.join(" ")}'`;
  switch (outcome.status) {
    case "missing": return { ok: false, reason: "rex_unavailable", message: REX_MISSING };
    case "unstartable": return { ok: false, reason: "command_failed", message: `Failed to start Rex: ${outcome.message}` };
    case "failed": return { ok: false, reason: "command_failed", message: `Failed to run Rex: ${outcome.message}` };
    case "aborted": return { ok: false, reason: "command_failed", message: `${command} was aborted.` };
    case "timed_out": return { ok: false, reason: "command_failed", message: `${command} timed out after ${options.timeoutMs}ms.` };
  }
  if (outcome.code !== 0) {
    const message = outcome.stderr.split(/\r?\n/).find((line) => line.trim())?.trim() ?? `Rex exited with code ${outcome.code}.`;
    // Rex documents no exit codes; these match its messages for a missing server and an unknown block.
    const reason = /no Rex server/i.test(message) ? "rex_unavailable" : /not found/i.test(message) ? "pane_missing" : "command_failed";
    return { ok: false, reason, message };
  }
  if (!options.json) return { ok: true, data: undefined };
  try {
    return { ok: true, data: JSON.parse(outcome.stdout) };
  } catch {
    return { ok: false, reason: "invalid_response", message: `${command} printed no JSON.` };
  }
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function records(value: unknown): Record<string, unknown>[] | undefined {
  return Array.isArray(value) && value.every((item) => record(item)) ? value as Record<string, unknown>[] : undefined;
}

function firstBlock(value: unknown): string | undefined {
  const ids = record(value)?.block_ids;
  return Array.isArray(ids) && typeof ids[0] === "string" ? ids[0] : undefined;
}

/**
 * Open a shell for the project and type the command into it, so a shell stays
 * when Pi exits; a block started as `rex split -- pi` closes when Pi exits.
 * "pane" splits the caller's block to the right, "tab" opens a tab in the
 * caller's session, and "space" a new Rex session named after the folder,
 * which no client shows until one selects it.
 */
export async function openRexPane(input: {
  blockId: string;
  projectRoot: string;
  command: string;
  focus?: boolean;
  placement?: ProjectPlacement;
  run?: RunRex;
  signal?: AbortSignal;
}): Promise<string> {
  const rex = input.run ?? runRex;
  // Rex reads a label that starts with "-" as an option.
  const label = basename(input.projectRoot).replace(/^-+/, "");
  const labelArg = label ? [label] : [];
  const focus = `--focus=${input.focus !== false}`;
  const call = (args: string[], json: boolean) => rex(args, { timeoutMs: 15_000, signal: input.signal, json });
  const fail = (message: string) => new Error(`Rex project pane error: ${message}`);

  // -b and -s take the caller's block: without them Rex uses whichever block or session has focus.
  const created = input.placement === "space"
    ? await call(["new", ...labelArg, "-c", input.projectRoot, "--json"], true)
    : input.placement === "tab"
      ? await call(["window", "new", ...labelArg, "-s", input.blockId, "-c", input.projectRoot, focus, "--json"], true)
      : await call(["split", "-s", input.blockId, "-b", input.blockId, "--split", "right", "-c", input.projectRoot, focus, "--json"], true);
  if (created.ok === false) throw fail(created.message);
  const blockId = input.placement === "space"
    ? firstBlock(records(record(created.data)?.initial_windows)?.[0])
    : firstBlock(created.data);
  if (!blockId) throw fail("Rex returned no block id.");

  // A block's full ID names its session, which may not be the caller's.
  // One shell word, so a Pi path with spaces runs as one program.
  const typed = await call(["send", "-s", blockId, "-b", blockId, "--", `'${input.command.replaceAll("'", "'\\''")}'`], false);
  const started = typed.ok ? await call(["send-key", "-s", blockId, "-b", blockId, "enter"], false) : typed;
  if (started.ok === false) {
    await rex(["block", "close", "-s", blockId, blockId], { timeoutMs: 5_000, json: false });
    throw fail(started.message);
  }
  return blockId;
}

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

export const rexHost: PaneHost = {
  kinds: ["rex"],
  name: "Rex",
  // Rex's own short form, as `rex ls` prints it.
  shortId: (id) => id.slice(-6),
  // Rex sets REX_BLOCK in every terminal it opens.
  detect: (env) => {
    const blockId = env.REX_BLOCK?.trim();
    return blockId ? { pane: { kind: "rex", id: blockId } } : undefined;
  },
  open: (from, launch) => openRexPane({ ...launch, blockId: from.id }),
  locate: (sessions) => locateRex(sessions),
};
