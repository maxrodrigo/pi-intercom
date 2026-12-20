import test from "node:test";
import assert from "node:assert/strict";
import { openRexPane } from "./panes.ts";
import type { RexResult, RunRex } from "./client.ts";

const CALLER = "block:01a285b2-77b1-715e-b9b6-c628219609cf";
const NEW_BLOCK = "block:01a285b7-d89b-70b7-9e6b-c6089d9ca891";

/** A stand-in for runRex that records each call's arguments (without --autostart=false, which runRex adds). */
function recordingRex(reply: (args: string[]) => RexResult): RunRex & { calls: string[][] } {
  const calls: string[][] = [];
  return Object.assign(async (args: string[]) => { calls.push(args); return reply(args); }, { calls });
}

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
