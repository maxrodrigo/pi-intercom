import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { HostLookup } from "./host.ts";
import { locateRex, openRexPane, runRex, type RexResult, type RunRex } from "./rex.ts";

const CALLER = "block:01a285b2-77b1-715e-b9b6-c628219609cf";
const NEW_BLOCK = "block:01a285b7-d89b-70b7-9e6b-c6089d9ca891";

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

test("openRexPane splits the caller's block, not the focused one, and types pi into its shell", async () => {
  const rex = recordingRex((args) => args[0] === "split"
    ? { ok: true, data: { anchor_id: CALLER, block_ids: [NEW_BLOCK], split_ids: ["split:1"], revision: 53 } }
    : { ok: true, data: {} });

  const launched = await openRexPane({ blockId: CALLER, projectRoot: "/repo", command: "pi", run: rex });

  assert.equal(launched, NEW_BLOCK);
  assert.deepEqual(rex.calls, [
    ["split", "-s", CALLER, "-b", CALLER, "--split", "right", "-c", "/repo", "--focus=true", "--json"],
    ["send", "-s", NEW_BLOCK, "-b", NEW_BLOCK, "--", "'pi'"],
    ["send-key", "-s", NEW_BLOCK, "-b", NEW_BLOCK, "enter"],
  ]);

  rex.calls.length = 0;
  await openRexPane({ blockId: CALLER, projectRoot: "/repo", command: "pi", focus: false, run: rex });
  assert.equal(rex.calls[0]!.includes("--focus=false"), true);
});

test("openRexPane opens a tab in the caller's session, or a new session, by placement", async () => {
  const rex = recordingRex((args) => {
    if (args[0] === "window") return { ok: true, data: { window_id: "window:1", block_ids: [NEW_BLOCK] } };
    if (args[0] === "new") return { ok: true, data: { session_id: "session:1", initial_windows: [{ window_id: "window:1", block_ids: [NEW_BLOCK] }] } };
    return { ok: true, data: {} };
  });

  await openRexPane({ blockId: CALLER, projectRoot: "/dev/repo", command: "pi", placement: "tab", focus: false, run: rex });
  assert.deepEqual(rex.calls, [
    ["window", "new", "repo", "-s", CALLER, "-c", "/dev/repo", "--focus=false", "--json"],
    ["send", "-s", NEW_BLOCK, "-b", NEW_BLOCK, "--", "'pi'"],
    ["send-key", "-s", NEW_BLOCK, "-b", NEW_BLOCK, "enter"],
  ]);

  rex.calls.length = 0;
  const launched = await openRexPane({ blockId: CALLER, projectRoot: "/dev/--repo", command: "pi", placement: "space", run: rex });
  assert.equal(launched, NEW_BLOCK);
  // Rex reads a label starting with "-" as an option.
  assert.deepEqual(rex.calls[0], ["new", "repo", "-c", "/dev/--repo", "--json"]);
});

test("openRexPane types the Pi command as one shell word", async () => {
  const rex = recordingRex((args) => args[0] === "split" ? { ok: true, data: { block_ids: [NEW_BLOCK] } } : { ok: true, data: {} });
  await openRexPane({ blockId: CALLER, projectRoot: "/repo", command: "/opt/my tools/it's pi", run: rex });
  assert.deepEqual(rex.calls[1]!.at(-1), "'/opt/my tools/it'\\''s pi'");
});

test("openRexPane closes the new block when Pi can't be started in it", async () => {
  const rex = recordingRex((args) => {
    if (args[0] === "split") return { ok: true, data: { block_ids: [NEW_BLOCK] } };
    if (args[0] === "send") return { ok: false, reason: "pane_missing", message: `Error: block target "${NEW_BLOCK}" not found` };
    return { ok: true, data: {} };
  });

  await assert.rejects(openRexPane({ blockId: CALLER, projectRoot: "/repo", command: "pi", run: rex }), /Rex project pane error: Error: block target ".*" not found$/);
  assert.deepEqual(rex.calls.at(-1), ["block", "close", "-s", NEW_BLOCK, NEW_BLOCK]);
});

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
