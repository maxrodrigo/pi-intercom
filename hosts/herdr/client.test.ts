import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHerdrClient, type HerdrResult } from "./client.ts";

test("the Herdr client reads each way a Herdr CLI can end, on the shared runner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-herdr-client-"));
  const bin = join(dir, "herdr");
  const script = (body: string, mode = 0o755) => { writeFileSync(bin, `#!/bin/sh\n${body}\n`); chmodSync(bin, mode); };
  const herdr = createHerdrClient({ bin, missingMessage: "no herdr here" });
  const failure = (result: HerdrResult<unknown>) => result.ok === false ? [result.error.code, result.error.message] : ["ok"];
  try {
    script(`echo '{"result":{"pane":{"id":"p1"}}}'`);
    assert.deepEqual(await herdr.run(["pane", "split"]), { ok: true, data: { pane: { id: "p1" } } });
    script("echo herdr 0.7.5");
    assert.deepEqual(await herdr.run(["--version"], { textOk: true }), { ok: true, data: "herdr 0.7.5" });
    script(`echo '{"error":{"code":"pane_not_found","message":"no such pane"}}'; exit 1`);
    assert.deepEqual(failure(await herdr.run(["pane", "run"])), ["NOT_FOUND", "no such pane"]);
    script("echo 'bad flag' >&2; exit 2");
    assert.deepEqual(failure(await herdr.run(["pane"])), ["VALIDATION_ERROR", "bad flag"]);
    script("exit 3");
    assert.deepEqual(failure(await herdr.run(["pane"])), ["VALIDATION_ERROR", "Herdr exited with code 3."]);
    script("sleep 5");
    assert.deepEqual(failure(await herdr.run(["api", "snapshot"], { timeoutMs: 100 })), ["TIMEOUT", "Herdr command 'api snapshot' timed out after 100ms."]);
    assert.deepEqual(failure(await herdr.run(["api", "snapshot"], { signal: AbortSignal.abort() })), ["TIMEOUT", "Herdr command 'api snapshot' was aborted."]);
    assert.deepEqual(failure(await createHerdrClient({ bin: join(dir, "absent"), missingMessage: "no herdr here" }).run(["ls"])), ["HERDR_UNAVAILABLE", "no herdr here"]);
    assert.match(failure(await herdr.run(["a\0b"]))[1]!, /^Failed to start Herdr: /);
    script("true", 0o644);
    assert.match(failure(await herdr.run(["ls"]))[1]!, /^Failed to run Herdr: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
