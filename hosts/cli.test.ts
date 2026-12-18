import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runCli } from "./cli.ts";

test("runCli reports each way a CLI can end", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-cli-"));
  const script = (name: string, body: string, mode = 0o755) => {
    const bin = join(dir, name);
    writeFileSync(bin, `#!/bin/sh\n${body}\n`);
    chmodSync(bin, mode);
    return bin;
  };
  try {
    assert.deepEqual(await runCli(script("ok", "echo out; echo err >&2"), [], { timeoutMs: 5_000 }), { status: "exited", code: 0, stdout: "out\n", stderr: "err\n" });
    assert.deepEqual(await runCli(script("fails", "echo why >&2; exit 3"), [], { timeoutMs: 5_000 }), { status: "exited", code: 3, stdout: "", stderr: "why\n" });
    assert.deepEqual(await runCli(join(dir, "absent"), [], { timeoutMs: 5_000 }), { status: "missing" });
    assert.deepEqual(await runCli(script("slow", "sleep 5"), [], { timeoutMs: 100 }), { status: "timed_out" });
    assert.deepEqual(await runCli(script("slow2", "sleep 5"), [], { timeoutMs: 5_000, signal: AbortSignal.abort() }), { status: "aborted" });
    assert.equal((await runCli(script("ok2", "true"), ["a\0b"], { timeoutMs: 5_000 })).status, "unstartable");
    assert.equal((await runCli(script("noexec", "true", 0o644), [], { timeoutMs: 5_000 })).status, "failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
