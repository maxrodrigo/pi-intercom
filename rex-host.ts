import { basename } from "node:path";
import type { ProjectPlacement } from "./config.ts";
import type { PaneHost } from "./pane-host.ts";
import { createHerdrClient, type HerdrClient, type HerdrResult } from "./hosts/herdr/client.ts";
import { projectCommand, resolveProjectRoot, type ProjectPaneLaunch } from "./project-agent.ts";
import type { HostLocation, SessionInfo } from "./types.ts";

const REX_MISSING = "Rex's 'rex' command is not on PATH. Install Rex or set REX_BIN.";
// A missing server must fail: an autostarted one is empty and lacks the caller's block.
const NO_AUTOSTART = "--autostart=false";

export function createRexClient(): HerdrClient {
  return createHerdrClient({ bin: process.env.REX_BIN?.trim() || "rex", name: "Rex", missingMessage: REX_MISSING });
}

function formatRexError(input: { code: string; message: string }): string {
  return `Rex project pane error (${input.code}): ${input.message}`;
}

function firstBlock(value: unknown): string | undefined {
  const ids = (value as { block_ids?: unknown } | undefined)?.block_ids;
  return Array.isArray(ids) && typeof ids[0] === "string" ? ids[0] : undefined;
}

/**
 * Open a shell for the project and type Pi into it, as Herdr's `pane run`
 * does, so a shell stays when Pi exits. A block started as `rex split -- pi`
 * closes when Pi exits. "pane" splits the caller's block to the right, "tab"
 * opens a tab in the caller's session, and "space" a new Rex session named
 * after the folder, which no client shows until one selects it.
 */
export async function openRexPane(input: {
  blockId: string;
  projectRoot: string;
  command: string;
  focus?: boolean;
  placement?: ProjectPlacement;
  client?: HerdrClient;
  signal?: AbortSignal;
}): Promise<ProjectPaneLaunch> {
  const client = input.client ?? createRexClient();
  // Rex reads a label that starts with "-" as an option.
  const label = basename(input.projectRoot).replace(/^-+/, "");
  const labelArg = label ? [label] : [];
  const focus = `--focus=${input.focus !== false}`;
  const run = (args: string[], timeoutMs = 15_000) => client.run<unknown>([NO_AUTOSTART, ...args], { timeoutMs, signal: input.signal });

  // -b and -s take the caller's block: without them Rex uses whichever block or session has focus.
  const created = input.placement === "space"
    ? await run(["new", ...labelArg, "-c", input.projectRoot, "--json"])
    : input.placement === "tab"
      ? await run(["window", "new", ...labelArg, "-s", input.blockId, "-c", input.projectRoot, focus, "--json"])
      : await run(["split", "-s", input.blockId, "-b", input.blockId, "--split", "right", "-c", input.projectRoot, focus, "--json"]);
  if (created.ok === false) throw new Error(formatRexError(created.error));
  const blockId = input.placement === "space"
    ? firstBlock((created.data as { initial_windows?: unknown[] }).initial_windows?.[0])
    : firstBlock(created.data);
  if (!blockId) throw new Error("Rex project pane error (PANE_GONE): Rex returned no block id.");

  // A block's full ID names its session, which may not be the caller's.
  // One shell word, so a Pi path with spaces runs as the Herdr app runs it: as one argv entry.
  const typed = await run(["send", "-s", blockId, "-b", blockId, "--", `'${input.command.replaceAll("'", "'\\''")}'`]);
  const started = typed.ok ? await run(["send-key", "-s", blockId, "-b", blockId, "enter"]) : typed;
  if (started.ok === false) {
    await client.run([NO_AUTOSTART, "block", "close", "-s", blockId, blockId], { timeoutMs: 5_000 });
    throw new Error(formatRexError(started.error));
  }
  return { paneId: blockId, projectRoot: input.projectRoot, command: input.command };
}

type BlockView = { block_id?: unknown };
type SessionView = {
  session_id?: unknown;
  label?: unknown;
  windows?: Array<{ window_id?: unknown; label?: unknown; layers?: Array<{ blocks?: BlockView[] }> }>;
};

type UnavailableReason = Extract<HostLocation, { status: "unavailable" }>["reason"];

function unavailable(blockId: string, reason: UnavailableReason, detail?: string): HostLocation {
  return { status: "unavailable", kind: "rex", paneId: blockId, reason, ...(detail ? { detail } : {}) };
}

// Rex documents no exit codes; these match its messages for a missing server and an unknown block.
function failureReason(result: Extract<HerdrResult<unknown>, { ok: false }>): UnavailableReason {
  if (result.error.code === "HERDR_UNAVAILABLE" || /no Rex server/i.test(result.error.message)) return "rex_unavailable";
  if (/not found/i.test(result.error.message)) return "pane_missing";
  return "command_failed";
}

async function locateBlock(client: HerdrClient, blockId: string, refreshedAt: number): Promise<HostLocation> {
  // A block's full ID names the session that holds it, and the ID survives
  // moves between windows and sessions, so it is the join key.
  const result = await client.run<SessionView>([NO_AUTOSTART, "session", "inspect", blockId, "--json"], { timeoutMs: 3_000 });
  if (result.ok === false) return unavailable(blockId, failureReason(result), result.error.message);
  const view = result.data;
  if (typeof view.session_id !== "string" || typeof view.label !== "string" || !Array.isArray(view.windows)) {
    return unavailable(blockId, "invalid_response", "rex session inspect omitted the session id, label or windows.");
  }
  const window = view.windows.find((item) => item.layers?.some((layer) => layer.blocks?.some((block) => block.block_id === blockId)));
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

/**
 * Resolve Rex-hosted sessions against live Rex state, one
 * `rex session inspect` per block. Never cached: the next list sees a move.
 */
export async function resolveRexLocations(
  sessions: SessionInfo[],
  options: { client?: HerdrClient; now?: () => number } = {},
): Promise<Map<string, HostLocation>> {
  const hosted = sessions.flatMap((session) => session.hostPane?.kind === "rex" ? [{ id: session.id, blockId: session.hostPane.id }] : []);
  if (hosted.length === 0) return new Map();
  const client = options.client ?? createRexClient();
  const refreshedAt = (options.now ?? Date.now)();
  const blockIds = [...new Set(hosted.map((session) => session.blockId))];
  const located = new Map(await Promise.all(blockIds.map(async (blockId) => [blockId, await locateBlock(client, blockId, refreshedAt)] as const)));
  return new Map(hosted.map((session) => [session.id, located.get(session.blockId)!]));
}

export const rexHost: PaneHost = {
  kinds: ["rex"],
  // Rex sets REX_BLOCK in every terminal it opens.
  detect: (env) => {
    const blockId = env.REX_BLOCK?.trim();
    return blockId ? { kind: "rex", id: blockId } : undefined;
  },
  openProjectPane: (pane, input) => openRexPane({
    blockId: pane.id,
    projectRoot: resolveProjectRoot(input.cwd),
    command: projectCommand(),
    focus: input.focus,
    placement: input.placement,
    signal: input.signal,
  }),
  resolveLocations: (sessions) => resolveRexLocations(sessions),
};
