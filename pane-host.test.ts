import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentHostPane, herdrAliases, hostPaneOf, openProjectPane, resolveHostLocations, sessionLocation, withLocations } from "./pane-host.ts";
import { isSessionInfo, isSessionRegistration } from "./broker/protocol.ts";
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

/**
 * Stand-ins for herdr, hc and herdr-app that log each call as "<bin> <args>"
 * and answer in the shapes the Herdr adapter reads.
 */
function herdrFixtures() {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-herdr-cli-"));
  const log = join(dir, "calls.log");
  writeFileSync(log, "");
  const script = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >> ${JSON.stringify(log)}\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  script("herdr", `case "$1 $2" in "--version "*) echo "herdr 0.7.5";; "pane split") echo '{"pane":{"id":"p9"}}';; *) echo '{}';; esac`);
  script("hc", `case "$1" in get) echo '{"labels":{"herdr.space":"sp1","herdr.tab":"tb1"}}';; run) echo '{"address":"t9"}';; esac`);
  script("herdr-app", `echo '{}'`);
  return { dir, calls: () => readFileSync(log, "utf-8").trim().split("\n").filter(Boolean) };
}

async function withEnvs<T>(values: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("openProjectPane uses the Herdr TUI in a Herdr pane and outside any host, and the Herdr app in its terminal", async () => {
  const fake = herdrFixtures();
  const project = mkdtempSync(join(tmpdir(), "pi-intercom-project-"));
  const base = { HERDR_BIN: join(fake.dir, "herdr"), PATH: `${fake.dir}:${process.env.PATH}`, REX_BLOCK: undefined, HERDR_PANE_ID: undefined, HC_TERMINAL_ID: undefined };
  try {
    for (const env of [{ HERDR_PANE_ID: "p1" }, {}]) {
      const launched = await withEnvs({ ...base, ...env }, () => openProjectPane({ cwd: project, focus: false, placement: "tab" }));
      assert.equal(launched.paneId, "p9");
    }
    assert.deepEqual(fake.calls().filter((call) => call.startsWith("herdr pane")).map((call) => call.split(" ").slice(0, 3).join(" ")),
      ["herdr pane split", "herdr pane run", "herdr pane split", "herdr pane run"]);

    const app = await withEnvs({ ...base, HC_TERMINAL_ID: "t3" }, () => openProjectPane({ cwd: project, focus: false, placement: "tab" }));
    assert.equal(app.paneId, "t9");
    // The caller's terminal decides the space the new tab opens in.
    assert.ok(fake.calls().includes("hc get t3 --json"));
    const run = fake.calls().find((call) => call.startsWith("hc run"));
    // "tab" leaves out the herdr.tab label, so the window opens a new tab of the caller's space.
    assert.match(run ?? "", /--label herdr\.space=sp1 --/);
    assert.doesNotMatch(run ?? "", /herdr\.tab=/);
  } finally {
    rmSync(fake.dir, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
});

test("the protocol accepts any host kind and reason, and refuses a malformed hostPane or hostLocation", () => {
  const base = session("s");
  const registration = { cwd: "/repo", model: "m", pid: 1, startedAt: 1, lastActivity: 1 };
  // A newer peer's host or reason must not get a registration or roster refused.
  assert.equal(isSessionRegistration({ ...registration, hostPane: { kind: "tmux", id: "%1" } }), true);
  assert.equal(isSessionInfo({ ...base, hostLocation: { status: "unavailable", kind: "tmux", paneId: "%1", reason: "server_gone" } }), true);
  assert.equal(isSessionInfo({ ...base, hostLocation: rexCurrent }), true);

  assert.equal(isSessionRegistration({ ...registration, hostPane: { kind: "rex" } }), false);
  assert.equal(isSessionInfo({ ...base, hostPane: { id: "block:a" } }), false);
  assert.equal(isSessionInfo({ ...base, hostLocation: { ...rexCurrent, tab: undefined } }), false);
  assert.equal(isSessionInfo({ ...base, hostLocation: { status: "unavailable", kind: "rex", paneId: "block:a" } }), false);
});
