import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { HerdrClient, HerdrResult } from "./hosts/herdr/client.ts";
import { createRexClient, openRexPane, resolveRexLocations } from "./rex-host.ts";
import type { SessionInfo } from "./types.ts";

const CALLER = "block:01a285b2-77b1-715e-b9b6-c628219609cf";
const NEW_BLOCK = "block:01a285b7-d89b-70b7-9e6b-c6089d9ca891";

function recordingClient(reply: (args: string[]) => HerdrResult<unknown>): HerdrClient & { calls: string[][] } {
  const calls: string[][] = [];
  return { calls, async run<T>(args: string[]) { calls.push(args); return reply(args) as HerdrResult<T>; } };
}

function session(id: string, rexBlockId?: string): SessionInfo {
  return { id, name: id, cwd: "/repo", model: "test", pid: 1, startedAt: 1, lastActivity: 1, ...(rexBlockId ? { hostPane: { kind: "rex", id: rexBlockId } } : {}) };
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
  const rex = recordingClient((args) => args[1] === "split"
    ? { ok: true, data: { anchor_id: CALLER, block_ids: [NEW_BLOCK], split_ids: ["split:1"], revision: 53 } }
    : { ok: true, data: {} });

  const launched = await openRexPane({ blockId: CALLER, projectRoot: "/repo", command: "pi", client: rex });

  assert.deepEqual(launched, { paneId: NEW_BLOCK, projectRoot: "/repo", command: "pi" });
  assert.deepEqual(rex.calls, [
    ["--autostart=false", "split", "-s", CALLER, "-b", CALLER, "--split", "right", "-c", "/repo", "--focus=true", "--json"],
    ["--autostart=false", "send", "-s", NEW_BLOCK, "-b", NEW_BLOCK, "--", "'pi'"],
    ["--autostart=false", "send-key", "-s", NEW_BLOCK, "-b", NEW_BLOCK, "enter"],
  ]);

  rex.calls.length = 0;
  await openRexPane({ blockId: CALLER, projectRoot: "/repo", command: "pi", focus: false, client: rex });
  assert.equal(rex.calls[0]!.includes("--focus=false"), true);
});

test("openRexPane opens a tab in the caller's session, or a new session, by placement", async () => {
  const rex = recordingClient((args) => {
    if (args[1] === "window") return { ok: true, data: { window_id: "window:1", block_ids: [NEW_BLOCK] } };
    if (args[1] === "new") return { ok: true, data: { session_id: "session:1", initial_windows: [{ window_id: "window:1", block_ids: [NEW_BLOCK] }] } };
    return { ok: true, data: {} };
  });

  await openRexPane({ blockId: CALLER, projectRoot: "/dev/repo", command: "pi", placement: "tab", focus: false, client: rex });
  assert.deepEqual(rex.calls, [
    ["--autostart=false", "window", "new", "repo", "-s", CALLER, "-c", "/dev/repo", "--focus=false", "--json"],
    ["--autostart=false", "send", "-s", NEW_BLOCK, "-b", NEW_BLOCK, "--", "'pi'"],
    ["--autostart=false", "send-key", "-s", NEW_BLOCK, "-b", NEW_BLOCK, "enter"],
  ]);

  rex.calls.length = 0;
  const launched = await openRexPane({ blockId: CALLER, projectRoot: "/dev/--repo", command: "pi", placement: "space", client: rex });
  assert.equal(launched.paneId, NEW_BLOCK);
  // Rex reads a label starting with "-" as an option.
  assert.deepEqual(rex.calls[0], ["--autostart=false", "new", "repo", "-c", "/dev/--repo", "--json"]);
});

test("openRexPane types the Pi command as one shell word", async () => {
  const rex = recordingClient((args) => args[1] === "split" ? { ok: true, data: { block_ids: [NEW_BLOCK] } } : { ok: true, data: {} });
  await openRexPane({ blockId: CALLER, projectRoot: "/repo", command: "/opt/my tools/it's pi", client: rex });
  assert.deepEqual(rex.calls[1]!.at(-1), "'/opt/my tools/it'\\''s pi'");
});

test("openRexPane closes the new block when Pi can't be started in it", async () => {
  const rex = recordingClient((args) => {
    if (args[1] === "split") return { ok: true, data: { block_ids: [NEW_BLOCK] } };
    if (args[1] === "send") return { ok: false, error: { code: "VALIDATION_ERROR", message: `Error: block target "${NEW_BLOCK}" not found` } };
    return { ok: true, data: {} };
  });

  await assert.rejects(openRexPane({ blockId: CALLER, projectRoot: "/repo", command: "pi", client: rex }), /Rex project pane error \(VALIDATION_ERROR\)/);
  assert.deepEqual(rex.calls.at(-1), ["--autostart=false", "block", "close", "-s", NEW_BLOCK, NEW_BLOCK]);
});

test("resolveRexLocations reads each block's session and window live", async () => {
  const rex = recordingClient(() => ({ ok: true, data: inspected }));
  const located = await resolveRexLocations([session("hosted", CALLER), session("plain")], { client: rex, now: () => 7 });

  assert.deepEqual(rex.calls, [["--autostart=false", "session", "inspect", CALLER, "--json"]]);
  assert.deepEqual([...located], [["hosted", {
    status: "current",
    kind: "rex",
    workspace: { id: inspected.session_id, label: "inbox" },
    tab: { id: "window:01a285b2-77bb-7a54-8d70-cf63a231b0bc", label: "Window a231b0bc" },
    paneId: CALLER,
    refreshedAt: 7,
  }]]);
});

test("resolveRexLocations does not run Rex when no session is in a Rex block", async () => {
  const rex = recordingClient(() => { throw new Error("must not run"); });
  assert.equal((await resolveRexLocations([session("plain")], { client: rex })).size, 0);
  assert.deepEqual(rex.calls, []);
});

test("resolveRexLocations reports a closed block, a stopped server and a missing rex", async () => {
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
    const located = (await resolveRexLocations([session("hosted", CALLER)], { client: createRexClient() })).get("hosted");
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

test("resolveRexLocations reports a block that is in no window as missing", async () => {
  const rex = recordingClient(() => ({ ok: true, data: { ...inspected, windows: inspected.windows.slice(0, 1) } }));
  const located = (await resolveRexLocations([session("hosted", CALLER)], { client: rex })).get("hosted");
  assert.equal(located?.status === "unavailable" && located.reason, "pane_missing");
});

test("resolveRexLocations reports an answer missing the fields it reads as invalid", async () => {
  const reason = async (data: unknown) => {
    const located = (await resolveRexLocations([session("hosted", CALLER)], { client: recordingClient(() => ({ ok: true, data })) })).get("hosted");
    return located?.status === "unavailable" ? located.reason : located?.status;
  };
  assert.equal(await reason({ windows: [] }), "invalid_response");
  assert.equal(await reason({ ...inspected, windows: [{ layers: [{ blocks: [{ block_id: CALLER }] }] }] }), "invalid_response");
});

test("the Rex runner names Rex in its errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-rex-slow-"));
  const bin = join(dir, "rex");
  writeFileSync(bin, "#!/bin/sh\nsleep 5\n");
  chmodSync(bin, 0o755);
  const previous = process.env.REX_BIN;
  process.env.REX_BIN = bin;
  try {
    const result = await createRexClient().run(["ls"], { timeoutMs: 100 });
    assert.equal(result.ok === false && result.error.message, "Rex command 'ls' timed out after 100ms.");
    const aborted = await createRexClient().run(["ls"], { signal: AbortSignal.abort() });
    assert.equal(aborted.ok === false && aborted.error.message, "Rex command 'ls' was aborted.");
    writeFileSync(bin, "#!/bin/sh\nexit 7\n");
    const exited = await createRexClient().run(["ls"]);
    assert.equal(exited.ok === false && exited.error.message, "Rex exited with code 7.");
    chmodSync(bin, 0o644);
    // Node's spawn throws at once on an argument with a NUL byte, before any process starts.
    const unstartable = await createRexClient().run(["ls", "\0"]);
    assert.match(unstartable.ok === false ? unstartable.error.message : "", /^Failed to start Rex: /);
    const unrunnable = await createRexClient().run(["ls"]);
    assert.match(unrunnable.ok === false ? unrunnable.error.message : "", /^Failed to run Rex: /);
  } finally {
    if (previous === undefined) delete process.env.REX_BIN;
    else process.env.REX_BIN = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
