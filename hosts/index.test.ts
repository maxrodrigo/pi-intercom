import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaneHost } from "./host.ts";
import { createHostRegistry, currentHost, hostName, hostNames, locateSessions, shortHostId } from "./index.ts";
import { locationText } from "../ui/host-display.ts";
import { openProjectPane } from "../project-agent.ts";

test("currentHost picks by policy: Herdr TUI, then Herdr app, then Rex", () => {
  const pi = { sessionFile: "/sessions/s.jsonl" };
  assert.deepEqual(currentHost({ HERDR_PANE_ID: "p1", HC_TERMINAL_ID: "t3", REX_BLOCK: "block:a" }, pi), { pane: { kind: "herdr-tui", id: "p1" }, sessionFile: "/sessions/s.jsonl" });
  assert.deepEqual(currentHost({ HC_TERMINAL_ID: "t3", REX_BLOCK: "block:a" }, pi), { pane: { kind: "herdr-app", id: "t3" } });
  assert.deepEqual(currentHost({ REX_BLOCK: "block:a" }, pi), { pane: { kind: "rex", id: "block:a" } });
  assert.equal(currentHost({ REX_BLOCK: " " }, pi), undefined);
});

test("the host list names the hosts it knows, as one phrase", () => {
  assert.equal(hostNames(), "Herdr or Rex");
});

test("each host names itself and shortens its own IDs; an unknown kind is shown as it is", () => {
  assert.deepEqual([hostName("herdr-tui"), hostName("herdr-app"), hostName("rex"), hostName("tmux")], ["Herdr", "Herdr", "Rex", "tmux"]);
  assert.equal(shortHostId("rex", "block:01a285b2-77b1-715e-b9b6-c628219609cf"), "9609cf");
  assert.equal(shortHostId("herdr-tui", "w1:p1"), "w1:p1");
  assert.equal(shortHostId("tmux", "%1"), "%1");
});

test("locateSessions asks each host for its own sessions, and gives a kind no host registers no location", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-hosts-"));
  const bin = join(dir, "rex");
  // An answer Rex never gives: the lookup reads it as invalid for that block, rather than failing.
  writeFileSync(bin, `#!/bin/sh\necho '{"session_id":"s","label":"l","windows":[null]}'\n`);
  chmodSync(bin, 0o755);
  const previous = process.env.REX_BIN;
  process.env.REX_BIN = bin;
  try {
    const located = await locateSessions([{ sessionId: "rex", pane: { kind: "rex", id: "block:a" } }, { sessionId: "newer", pane: { kind: "tmux", id: "%1" } }]);
    const rex = located.get("rex");
    assert.equal(rex?.status === "unavailable" && rex.reason, "invalid_response");
    // A newer peer's host: no location rather than one made up.
    assert.equal(located.has("newer"), false);
  } finally {
    if (previous === undefined) delete process.env.REX_BIN;
    else process.env.REX_BIN = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an adapter that throws gets a host_error for its sessions, shown where locations are read, and the others are still located", async () => {
  const fake = (name: string, kind: string, locate: PaneHost["locate"]): PaneHost => ({
    kinds: { [kind]: { label: name, placements: ["pane"] } }, name, detect: () => undefined, open: () => assert.fail("not opened here"), locate,
  });
  const registry = createHostRegistry([
    fake("Broken", "broken", async () => { throw new TypeError("cannot read properties of undefined"); }),
    fake("Working", "working", async (sessions) => new Map(sessions.map((session) => [session.sessionId, {
      status: "current", kind: "working", workspace: { id: "w", label: "W" }, tab: { id: "t", label: "T" }, paneId: session.pane.id, refreshedAt: 1,
    }] as const))),
  ], { placements: ["pane"], open: () => assert.fail("not opened here") });
  const errors: unknown[][] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    const located = await registry.locateSessions([
      { sessionId: "a", pane: { kind: "broken", id: "p1" } },
      { sessionId: "b", pane: { kind: "working", id: "p2" } },
    ]);
    assert.deepEqual(located.get("a"), { status: "unavailable", kind: "broken", paneId: "p1", reason: "host_error", detail: "TypeError: cannot read properties of undefined" });
    assert.equal(located.get("b")?.status, "current");
    assert.match(String(errors[0]?.[0]), /Broken failed to locate sessions/);

    const session = { id: "a", cwd: "/repo", model: "m", pid: 1, startedAt: 1, lastActivity: 1, hostLocation: located.get("a")! };
    assert.equal(locationText(session, "full"), "broken location unavailable: host_error (pane p1): TypeError: cannot read properties of undefined");
  } finally {
    console.error = consoleError;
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
      const launched = await withEnvs({ ...base, ...env }, () => openProjectPane({ cwd: project, focus: false, placement: "pane" }));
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

test("a placement the pane can't open fails with a clear error, before running any multiplexer command", async () => {
  const fake = herdrFixtures();
  const project = mkdtempSync(join(tmpdir(), "pi-intercom-project-"));
  const base = { HERDR_BIN: join(fake.dir, "herdr"), PATH: `${fake.dir}:${process.env.PATH}`, REX_BLOCK: undefined, HERDR_PANE_ID: undefined, HC_TERMINAL_ID: undefined };
  try {
    await assert.rejects(
      withEnvs({ ...base, HERDR_PANE_ID: "p1" }, () => openProjectPane({ cwd: project, focus: false, placement: "tab" })),
      /^Error: From the Herdr TUI, a project pane can't open as "tab", only as "pane"\. Set projectPlacement in the intercom config to "pane"\.$/,
    );
    await assert.rejects(
      withEnvs(base, () => openProjectPane({ cwd: project, focus: false, placement: "space" })),
      /^Error: Outside any multiplexer, a project pane can't open as "space", only as "pane"\./,
    );
    assert.deepEqual(fake.calls(), []);
  } finally {
    rmSync(fake.dir, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
});

test("every placement a host declares opens a pane", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-intercom-placements-"));
  const project = mkdtempSync(join(tmpdir(), "pi-intercom-project-"));
  const script = (name: string, body: string) => { writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, name), 0o755); };
  // Stand-ins answering as each CLI does when it opens a pane, in Rex 0.1.0-preview.25's and Herdr's shapes.
  script("rex", `case "$2 $3" in "split "*|"window new") echo '{"block_ids":["block:new"]}';; "new "*) echo '{"initial_windows":[{"block_ids":["block:new"]}]}';; esac`);
  script("hc", `case "$1" in get) echo '{"labels":{"herdr.space":"sp1","herdr.tab":"tb1"}}';; run) echo '{"address":"t9"}';; esac`);
  script("herdr-app", `case "$1 $2" in "ls "*) echo '{"spaces":[]}';; "do space.new") echo '{"terminal":"t7"}';; *) echo '{}';; esac`);
  const base = { REX_BIN: join(dir, "rex"), PATH: `${dir}:${process.env.PATH}`, REX_BLOCK: undefined, HERDR_PANE_ID: undefined, HC_TERMINAL_ID: undefined };
  try {
    for (const [env, kind] of [[{ HC_TERMINAL_ID: "t3" }, "herdr-app"], [{ REX_BLOCK: "block:caller" }, "rex"]] as const) {
      for (const placement of ["pane", "tab", "space"] as const) {
        const launched = await withEnvs({ ...base, ...env }, () => openProjectPane({ cwd: project, focus: false, placement }));
        assert.ok(launched.paneId, `${kind} opens ${placement}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
});
