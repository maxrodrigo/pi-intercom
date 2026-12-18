import { runCli } from "../cli.ts";

export type HerdrErrorCode =
  | "HERDR_UNAVAILABLE"
  | "HERDR_UNSUPPORTED_VERSION"
  | "PANE_GONE"
  | "NOT_FOUND"
  | "TIMEOUT"
  | "VALIDATION_ERROR";

export type HerdrResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: HerdrErrorCode; message: string; details?: unknown } };

export interface HerdrClient {
  run<T = unknown>(args: string[], options?: { timeoutMs?: number; signal?: AbortSignal; textOk?: boolean }): Promise<HerdrResult<T>>;
}

export const TUI_MISSING = "Herdr is not installed or is not on PATH. Install Herdr 0.7.5+ or set HERDR_BIN. With the Herdr desktop app, run Pi in a Herdr terminal.";
export const HC_MISSING = "herdr-core's 'hc' is not on PATH. Install the Herdr desktop app (herdr-app with herdr-core).";
export const APP_MISSING = "'herdr-app' is not on PATH. Install the Herdr desktop app.";

export function error(code: HerdrErrorCode, message: string, details?: unknown): HerdrResult<never> {
  return { ok: false, error: { code, message, ...(details !== undefined ? { details } : {}) } };
}

function parseLastJson(value: string): unknown | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try { return JSON.parse(trimmed) as unknown; } catch {}
  for (const line of trimmed.split(/\r?\n/).reverse()) {
    try { return JSON.parse(line) as unknown; } catch {}
  }
  return undefined;
}

function normalizeCode(raw: unknown): HerdrErrorCode {
  const code = String(raw ?? "").toLowerCase();
  if (code.includes("timeout") || code.includes("timed_out")) return "TIMEOUT";
  if (code.includes("gone")) return "PANE_GONE";
  if (code.includes("not_found") || code.includes("not-found") || code === "no_such_pane") return "NOT_FOUND";
  return "VALIDATION_ERROR";
}


/** Runs a Herdr CLI and parses its JSON. `name` labels its errors; Rex uses this runner too. */
export function createHerdrClient(options: { bin?: string; name?: string; missingMessage?: string } = {}): HerdrClient {
  const bin = options.bin ?? process.env.HERDR_BIN ?? "herdr";
  const name = options.name ?? "Herdr";
  const missingMessage = options.missingMessage ?? TUI_MISSING;
  return {
    async run<T>(args: string[], runOptions: { timeoutMs?: number; signal?: AbortSignal; textOk?: boolean } = {}): Promise<HerdrResult<T>> {
      const timeoutMs = runOptions.timeoutMs ?? 15_000;
      const outcome = await runCli(bin, args, { timeoutMs, signal: runOptions.signal });
      switch (outcome.status) {
        case "missing": return error("HERDR_UNAVAILABLE", missingMessage);
        case "unstartable": return error("HERDR_UNAVAILABLE", `Failed to start ${name}: ${outcome.message}`);
        case "failed": return error("HERDR_UNAVAILABLE", `Failed to run ${name}: ${outcome.message}`);
        case "aborted": return error("TIMEOUT", `${name} command '${args.join(" ")}' was aborted.`);
        case "timed_out": return error("TIMEOUT", `${name} command '${args.join(" ")}' timed out after ${timeoutMs}ms.`);
      }
      const { code: exitCode, stdout, stderr } = outcome;
      const parsed = parseLastJson(stdout) ?? (exitCode === 0 ? undefined : parseLastJson(stderr));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "error" in parsed) {
        // TUI and hc errors are {code|kind, message}; herdr-app's are a bare string.
        const raw = (parsed as { error?: unknown }).error;
        const fields = typeof raw === "string" ? { message: raw } : raw as { code?: unknown; kind?: unknown; message?: unknown } | undefined;
        return error(normalizeCode(fields?.code ?? fields?.kind), String(fields?.message ?? "Herdr command failed."), raw);
      }
      if (exitCode === 0) {
        if (parsed !== undefined) {
          const envelope = parsed as { result?: unknown };
          return { ok: true, data: (envelope.result ?? parsed) as T };
        }
        return { ok: true, data: (runOptions.textOk ? stdout.trim() : {}) as T };
      }
      const message = stderr.split(/\r?\n/).find((line) => line.trim())?.trim() ?? `${name} exited with code ${exitCode}.`;
      return error("VALIDATION_ERROR", message, { exitCode });
    },
  };
}
