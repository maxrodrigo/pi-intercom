import { execFile } from "node:child_process";

/** What running a multiplexer's CLI came to. Each adapter reads stdout and stderr its own way. */
export type CliOutcome =
  | { status: "exited"; code: number | null; stdout: string; stderr: string }
  | { status: "missing" }
  | { status: "timed_out" }
  | { status: "aborted" }
  /** Node refused to start it, before any process existed, such as for an argument with a NUL byte. */
  | { status: "unstartable"; message: string }
  /** The process could not run, for a reason other than a missing binary. */
  | { status: "failed"; message: string };

export function runCli(bin: string, args: readonly string[], options: { timeoutMs: number; signal?: AbortSignal }): Promise<CliOutcome> {
  return new Promise((resolve) => {
    try {
      // No output limit, as the CLIs' own output decides the size (a snapshot of a large workspace).
      execFile(bin, args, { timeout: options.timeoutMs, signal: options.signal, maxBuffer: Infinity, windowsHide: true }, (cause, stdout, stderr) => {
        if (!cause) return resolve({ status: "exited", code: 0, stdout, stderr });
        const error = cause as NodeJS.ErrnoException & { killed?: boolean; signal?: NodeJS.Signals | null };
        if (error.name === "AbortError") return resolve({ status: "aborted" });
        if (error.code === "ENOENT") return resolve({ status: "missing" });
        if (error.killed && error.code === null) return resolve({ status: "timed_out" });
        if (typeof error.code === "number" || error.code === null) return resolve({ status: "exited", code: error.code ?? null, stdout, stderr });
        resolve({ status: "failed", message: error.message });
      });
    } catch (cause) {
      resolve({ status: "unstartable", message: cause instanceof Error ? cause.message : String(cause) });
    }
  });
}
