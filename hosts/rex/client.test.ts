import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runRex, type RexResult } from "./client.ts";

test("runRex names Rex in its errors, never starts a server, and reads JSON only when asked", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-rex-run-"));
  const bin = join(dir, "rex");
  const log = join(dir, "argv");
  const previous = process.env.REX_BIN;
  process.env.REX_BIN = bin;
  const script = (body: string, mode = 0o755) => { writeFileSync(bin, `#!/bin/sh\necho "$@" > ${JSON.stringify(log)}\n${body}\n`); chmodSync(bin, mode); };
  const message = (result: RexResult) => result.ok === false ? result.message : "";
  try {
    script(`echo '{"block_ids":["b"]}'`);
    assert.deepEqual(await runRex(["split", "--json"], { timeoutMs: 5_000, json: true }), { ok: true, data: { block_ids: ["b"] } });
    assert.equal(readFileSync(log, "utf-8").trim(), "--autostart=false split --json");
    assert.deepEqual(await runRex(["send-key", "enter"], { timeoutMs: 5_000, json: false }), { ok: true, data: undefined });
    script("echo not json");
    assert.deepEqual(await runRex(["ls", "--json"], { timeoutMs: 5_000, json: true }), { ok: false, reason: "invalid_response", message: "Rex command 'ls --json' printed no JSON." });
    script("sleep 5");
    assert.equal(message(await runRex(["ls"], { timeoutMs: 100, json: false })), "Rex command 'ls' timed out after 100ms.");
    assert.equal(message(await runRex(["ls"], { timeoutMs: 5_000, signal: AbortSignal.abort(), json: false })), "Rex command 'ls' was aborted.");
    script("exit 7");
    assert.equal(message(await runRex(["ls"], { timeoutMs: 5_000, json: false })), "Rex exited with code 7.");
    // Node's spawn throws at once on an argument with a NUL byte, before any process starts.
    assert.match(message(await runRex(["ls", "\0"], { timeoutMs: 5_000, json: false })), /^Failed to start Rex: /);
    script("true", 0o644);
    assert.match(message(await runRex(["ls"], { timeoutMs: 5_000, json: false })), /^Failed to run Rex: /);
  } finally {
    if (previous === undefined) delete process.env.REX_BIN;
    else process.env.REX_BIN = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
