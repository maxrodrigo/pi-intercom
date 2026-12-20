import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { HostLookup } from "../host.ts";
import type { RexResult, RunRex } from "./client.ts";
import { locateRex } from "./location.ts";

const CALLER = "block:01a285b2-77b1-715e-b9b6-c628219609cf";

/** A stand-in for runRex that records each call's arguments (without --autostart=false, which runRex adds). */
function recordingRex(reply: (args: string[]) => RexResult): RunRex & { calls: string[][] } {
  const calls: string[][] = [];
  return Object.assign(async (args: string[]) => { calls.push(args); return reply(args); }, { calls });
}

function session(sessionId: string, blockId: string): HostLookup {
  return { sessionId, pane: { kind: "rex", id: blockId } };
}

// Trimmed from `rex session inspect <block> --json`, Rex 0.1.0-preview.25.
const inspected = {
  revision: 38,
  session_id: "session:01a28059-1157-7071-b97e-fb8a05158c70",
  label: "inbox",
  active_window_id: "window:01a285b2-77bb-7a54-8d70-cf63a231b0bc",
  windows: [
    {
      window_id: "window:01a28059-1163-71f6-bcce-8a8417895694",
      label: "pi-now",
      focused_block_id: "block:01a284c5-0d4d-7d3a-8442-2421e873b8c0",
      layers: [{ kind: "tiled", blocks: [{ block_id: "block:01a284c5-0d4d-7d3a-8442-2421e873b8c0", label: "shell" }] }],
    },
    {
      window_id: "window:01a285b2-77bb-7a54-8d70-cf63a231b0bc",
      label: "Window a231b0bc",
      focused_block_id: CALLER,
      layers: [{ kind: "tiled", blocks: [{ block_id: CALLER, label: "shell" }] }],
    },
  ],
};

test("locateRex reads each block's session and window live", async () => {
  const rex = recordingRex(() => ({ ok: true, data: inspected }));
  const located = await locateRex([session("hosted", CALLER)], { run: rex, now: () => 7 });

  assert.deepEqual(rex.calls, [["session", "inspect", CALLER, "--json"]]);
  assert.deepEqual([...located], [["hosted", {
    status: "current",
    kind: "rex",
    workspace: { id: inspected.session_id, label: "inbox" },
    tab: { id: "window:01a285b2-77bb-7a54-8d70-cf63a231b0bc", label: "Window a231b0bc" },
    paneId: CALLER,
    refreshedAt: 7,
  }]]);
});

test("locateRex does not run Rex when no session is in a Rex block", async () => {
  const rex = recordingRex(() => assert.fail("must not run"));
  assert.equal((await locateRex([], { run: rex })).size, 0);
  assert.deepEqual(rex.calls, []);
});

test("locateRex reports a closed block, a stopped server and a missing rex", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-rex-"));
  const previous = process.env.REX_BIN;
  // Messages and exit codes recorded from Rex 0.1.0-preview.25.
  const fixture = (name: string, stderr: string, code: number) => {
    const bin = join(dir, name);
    writeFileSync(bin, `#!/bin/sh\necho ${JSON.stringify(stderr)} >&2\nexit ${code}\n`);
    chmodSync(bin, 0o755);
    return bin;
  };
  const reason = async (bin: string) => {
    process.env.REX_BIN = bin;
    const located = (await locateRex([session("hosted", CALLER)])).get("hosted");
    return located?.status === "unavailable" ? located.reason : located?.status;
  };
  try {
    assert.equal(await reason(fixture("gone", `Error: session target "${CALLER}" not found: no open block has ID "${CALLER}"`, 3)), "pane_missing");
    assert.equal(await reason(fixture("down", "Error: no Rex server is running at /run/user/1000/rex/server.sock, and autostart is disabled", 4)), "rex_unavailable");
    assert.equal(await reason(join(dir, "absent")), "rex_unavailable");
    assert.equal(await reason(fixture("other", "Error: something else", 1)), "command_failed");
  } finally {
    if (previous === undefined) delete process.env.REX_BIN;
    else process.env.REX_BIN = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("locateRex reports a block that is in no window as missing", async () => {
  const rex = recordingRex(() => ({ ok: true, data: { ...inspected, windows: inspected.windows.slice(0, 1) } }));
  const located = (await locateRex([session("hosted", CALLER)], { run: rex })).get("hosted");
  assert.equal(located?.status === "unavailable" && located.reason, "pane_missing");
});

test("locateRex reports an answer missing the fields it reads as invalid", async () => {
  const reason = async (data: unknown) => {
    const located = (await locateRex([session("hosted", CALLER)], { run: recordingRex(() => ({ ok: true, data })) })).get("hosted");
    return located?.status === "unavailable" ? located.reason : located?.status;
  };
  assert.equal(await reason({ windows: [] }), "invalid_response");
  assert.equal(await reason({ ...inspected, windows: [{ layers: [{ blocks: [{ block_id: CALLER }] }] }] }), "invalid_response");
});

test("locateRex keeps a bad answer for one block from failing the others", async () => {
  const OTHER = "block:other";
  const rex = recordingRex((args) => args[2] === OTHER
    ? { ok: true, data: { ...inspected, windows: [{ window_id: "window:x", label: "x", layers: [null] }] } }
    : { ok: true, data: inspected });
  const located = await locateRex([session("hosted", CALLER), session("broken", OTHER)], { run: rex });
  assert.equal(located.get("hosted")?.status, "current");
  const broken = located.get("broken");
  assert.equal(broken?.status === "unavailable" && broken.reason, "pane_missing");
});

test("locateRex shares one inspect per block among lists in flight together, and keeps nothing after", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-rex-share-"));
  const bin = join(dir, "rex");
  const log = join(dir, "calls");
  writeFileSync(bin, `#!/bin/sh\necho x >> ${JSON.stringify(log)}\nsleep 0.2\necho '${JSON.stringify(inspected)}'\n`);
  chmodSync(bin, 0o755);
  const previous = process.env.REX_BIN;
  process.env.REX_BIN = bin;
  const calls = () => readFileSync(log, "utf-8").trim().split("\n").length;
  try {
    const together = await Promise.all([locateRex([session("a", CALLER)]), locateRex([session("b", CALLER)])]);
    assert.deepEqual(together.map((located) => [...located.values()][0]?.status), ["current", "current"]);
    assert.equal(calls(), 1);
    await locateRex([session("c", CALLER)]);
    assert.equal(calls(), 2);
  } finally {
    if (previous === undefined) delete process.env.REX_BIN;
    else process.env.REX_BIN = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
