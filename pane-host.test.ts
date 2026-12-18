import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentHostPane, herdrAliases, hostPaneOf, resolveHostLocations, sessionLocation, withLocations } from "./pane-host.ts";
import type { HostLocation, SessionInfo } from "./types.ts";

function session(id: string, extra: Partial<SessionInfo> = {}): SessionInfo {
  return { id, name: id, cwd: "/repo", model: "test", pid: 1, startedAt: 1, lastActivity: 1, ...extra };
}

const herdrCurrent: HostLocation = {
  status: "current", kind: "herdr-tui", workspace: { id: "w1", label: "API" }, tab: { id: "t1", label: "Review" }, paneId: "p9", refreshedAt: 5,
};
const rexCurrent: HostLocation = {
  status: "current", kind: "rex", workspace: { id: "session:a", label: "inbox" }, tab: { id: "window:a", label: "E2E" }, paneId: "block:a", refreshedAt: 5,
};

test("currentHostPane picks the innermost host: Herdr TUI, then Herdr app, then Rex", () => {
  assert.deepEqual(currentHostPane({ HERDR_PANE_ID: "p1", HC_TERMINAL_ID: "t3", REX_BLOCK: "block:a" }), { kind: "herdr-tui", id: "p1" });
  assert.deepEqual(currentHostPane({ HC_TERMINAL_ID: "t3", REX_BLOCK: "block:a" }), { kind: "herdr-app", id: "t3" });
  assert.deepEqual(currentHostPane({ REX_BLOCK: "block:a" }), { kind: "rex", id: "block:a" });
  assert.equal(currentHostPane({ REX_BLOCK: " " }), undefined);
});

test("an older client's Herdr fields and a newer client's hostPane name the same pane", () => {
  for (const pane of [{ kind: "herdr-tui", id: "p1" }, { kind: "herdr-app", id: "t3" }] as const) {
    assert.deepEqual(hostPaneOf(herdrAliases(pane)), pane);
  }
  assert.deepEqual(herdrAliases({ kind: "rex", id: "block:a" }), {});
  assert.deepEqual(hostPaneOf({ hostPane: { kind: "rex", id: "block:a" } }), { kind: "rex", id: "block:a" });
});

test("withLocations keeps herdrLocation for older clients exactly as before", () => {
  const herdr = session("herdr", { hostPane: { kind: "herdr-tui", id: "p1" }, herdrPaneId: "p1" });
  const rex = session("rex", { hostPane: { kind: "rex", id: "block:a" } });
  const plain = session("plain");

  const mixed = withLocations([herdr, rex, plain], new Map([["herdr", herdrCurrent], ["rex", rexCurrent]]));
  const { kind: _kind, ...herdrLocation } = herdrCurrent;
  assert.deepEqual(mixed.map((item) => [item.hostLocation, item.herdrLocation]), [
    [herdrCurrent, herdrLocation],
    [rexCurrent, { status: "not_hosted" }],
    [undefined, { status: "not_hosted" }],
  ]);

  // Without a Herdr pane in the roster, no session gets herdrLocation.
  const rexOnly = withLocations([rex, plain], new Map([["rex", rexCurrent]]));
  assert.deepEqual(rexOnly, [{ ...rex, hostLocation: rexCurrent }, plain]);
});

test("sessionLocation reads an older broker's herdrLocation", () => {
  const { kind: _kind, ...herdrLocation } = herdrCurrent;
  assert.deepEqual(sessionLocation(session("old", { herdrPaneId: "p1", herdrLocation })), herdrCurrent);
  assert.equal(sessionLocation(session("old", { herdrLocation: { status: "not_hosted" } })), undefined);
  assert.deepEqual(sessionLocation(session("new", { hostLocation: rexCurrent })), rexCurrent);
});

test("resolveHostLocations reports a host whose lookup throws, and keeps the roster", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-rex-throws-"));
  const bin = join(dir, "rex");
  // An answer Rex never gives: a window that isn't an object makes the Rex lookup throw.
  writeFileSync(bin, `#!/bin/sh\necho '{"session_id":"s","label":"l","windows":[null]}'\n`);
  chmodSync(bin, 0o755);
  const previous = process.env.REX_BIN;
  process.env.REX_BIN = bin;
  try {
    const located = await resolveHostLocations([session("rex", { hostPane: { kind: "rex", id: "block:a" } }), session("plain")], { sessionPaths: new Map() });
    const rex = located.get("rex");
    assert.equal(rex?.status === "unavailable" && rex.reason, "command_failed");
    assert.equal(located.has("plain"), false);
  } finally {
    if (previous === undefined) delete process.env.REX_BIN;
    else process.env.REX_BIN = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
