import { runCli } from "../cli.ts";

const REX_MISSING = "Rex's 'rex' command is not on PATH. Install Rex or set REX_BIN.";
// A missing server must fail: an autostarted one is empty and lacks the caller's block.
const NO_AUTOSTART = "--autostart=false";

export type Reason = "rex_unavailable" | "pane_missing" | "command_failed" | "invalid_response";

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

export function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function records(value: unknown): Record<string, unknown>[] | undefined {
  return Array.isArray(value) && value.every((item) => record(item)) ? value as Record<string, unknown>[] : undefined;
}

