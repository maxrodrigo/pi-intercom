import assert from "node:assert/strict";
import test from "node:test";
import type { HostLookup } from "../host.ts";
import { createHerdrClient, type HerdrClient, type HerdrResult } from "./client.ts";
import { locateHerdr } from "./location.ts";

function tui(sessionId: string, paneId: string, sessionFile?: string): HostLookup {
  return { sessionId, pane: { kind: "herdr-tui", id: paneId }, ...(sessionFile ? { sessionFile } : {}) };
}

function app(sessionId: string, terminalId: string): HostLookup {
  return { sessionId, pane: { kind: "herdr-app", id: terminalId } };
}

function snapshot(workspaceId: string, workspaceLabel: string, tabId: string, tabLabel: string, paneId = "pane-1"): unknown {
  return {
    snapshot: {
      panes: [
        { pane_id: paneId, tab_id: tabId, workspace_id: workspaceId, agent_session: { kind: "path", source: "herdr:pi", value: "/sessions/hosted.jsonl" } },
        { pane_id: "pane-2", tab_id: tabId, workspace_id: workspaceId },
      ],
      tabs: [{ tab_id: tabId, workspace_id: workspaceId, label: tabLabel }],
      workspaces: [{ workspace_id: workspaceId, label: workspaceLabel }],
    },
  };
}

function client(results: HerdrResult<unknown>[]): HerdrClient & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    async run<T>(args: string[]): Promise<HerdrResult<T>> {
      calls.push(args);
      return results.shift() as HerdrResult<T>;
    },
  };
}

test("does not invoke Herdr when no session is in a Herdr pane", async () => {
  const herdr = client([]);
  const appClient = client([]);
  assert.equal((await locateHerdr([], { client: herdr, appClient })).size, 0);
  assert.deepEqual([herdr.calls, appClient.calls], [[], []]);
});

test("resolves hosted sessions from one current snapshot", async () => {
  const herdr = client([{ ok: true, data: snapshot("workspace-1", "Platform", "tab-1", "API") }]);
  const located = await locateHerdr([tui("hosted", "pane-1"), tui("second-hosted", "pane-2")], { client: herdr, now: () => 42 });

  assert.deepEqual(herdr.calls, [["api", "snapshot"]]);
  assert.deepEqual(located.get("hosted"), {
    status: "current",
    kind: "herdr-tui",
    workspace: { id: "workspace-1", label: "Platform" },
    tab: { id: "tab-1", label: "API" },
    paneId: "pane-1",
    refreshedAt: 42,
  });
  assert.equal(located.get("second-hosted")?.status, "current");
});

test("refreshes a moved pane instead of retaining its old tab or workspace", async () => {
  const herdr = client([
    { ok: true, data: snapshot("workspace-1", "Platform", "tab-1", "API", "pane-before") },
    { ok: true, data: snapshot("workspace-2", "Research", "tab-2", "Review", "pane-after") },
  ]);
  const hosted = tui("hosted", "launch-pane", "/sessions/hosted.jsonl");

  const first = (await locateHerdr([hosted], { client: herdr, now: () => 10 })).get("hosted");
  const second = (await locateHerdr([hosted], { client: herdr, now: () => 20 })).get("hosted");

  assert.equal(first?.status === "current" && first.workspace.id, "workspace-1");
  assert.equal(first?.status === "current" && first.paneId, "pane-before");
  assert.equal(second?.status === "current" && second.workspace.id, "workspace-2");
  assert.equal(second?.status === "current" && second.tab.id, "tab-2");
  assert.equal(second?.status === "current" && second.paneId, "pane-after");
  assert.equal(herdr.calls.length, 2);
});

test("marks a registered pane missing from the live snapshot as unavailable", async () => {
  const herdr = client([{ ok: true, data: snapshot("workspace-1", "Platform", "tab-1", "API", "other-pane") }]);
  const located = await locateHerdr([tui("stale", "gone-pane")], { client: herdr });

  assert.deepEqual(located.get("stale"), {
    status: "unavailable",
    kind: "herdr-tui",
    paneId: "gone-pane",
    reason: "pane_missing",
    detail: "The hosted Pi session is absent from the current Herdr snapshot.",
  });
});

test("does not confidently choose between duplicate Pi session identities", async () => {
  const data = snapshot("workspace-1", "Platform", "tab-1", "API") as {
    snapshot: { panes: Array<Record<string, unknown>> };
  };
  data.snapshot.panes[1]!.agent_session = { kind: "path", source: "herdr:pi", value: "/sessions/hosted.jsonl" };
  const herdr = client([{ ok: true, data }]);
  const located = await locateHerdr([tui("hosted", "launch-pane", "/sessions/hosted.jsonl")], { client: herdr });

  assert.deepEqual(located.get("hosted"), {
    status: "unavailable",
    kind: "herdr-tui",
    paneId: "launch-pane",
    reason: "invalid_response",
    detail: "Multiple Herdr panes advertise the same Pi session identity.",
  });
});

test("matches the live Herdr snapshot contract when running under Herdr", {
  skip: !process.env.HERDR_ENV || !process.env.HERDR_PANE_ID,
}, async () => {
  const paneId = process.env.HERDR_PANE_ID!;
  const liveClient = createHerdrClient();
  const initial = await liveClient.run<{ snapshot?: { panes?: Array<{ pane_id?: string; agent_session?: { kind?: string; source?: string; value?: string } }> } }>(["api", "snapshot"]);
  assert.equal(initial.ok, true, JSON.stringify(initial));
  if (!initial.ok) return;
  const livePane = initial.data.snapshot?.panes?.find((pane) => pane.pane_id === paneId);
  const sessionPath = livePane?.agent_session?.kind === "path" && livePane.agent_session.source === "herdr:pi"
    ? livePane.agent_session.value
    : undefined;
  assert.ok(sessionPath, JSON.stringify(livePane));
  const located = (await locateHerdr([tui("live", "obsolete-launch-alias", sessionPath!)], { client: liveClient })).get("live");
  assert.equal(located?.status, "current", JSON.stringify(located));
  if (located?.status === "current") {
    assert.ok(located.workspace.id);
    assert.ok(located.workspace.label);
    assert.ok(located.tab.id);
    assert.ok(located.tab.label);
  }
});

test("matches the live herdr-app ls contract when running in a Herdr app terminal", {
  skip: !process.env.HC_TERMINAL_ID,
}, async () => {
  const located = (await locateHerdr([app("live", process.env.HC_TERMINAL_ID!)])).get("live");
  assert.equal(located?.status, "current", JSON.stringify(located));
  if (located?.status === "current") {
    assert.ok(located.workspace.label);
    assert.ok(located.tab.label);
    assert.ok(located.paneId);
  }
});

test("marks the location unavailable when the Herdr command fails", async () => {
  const herdr = client([{ ok: false, error: { code: "HERDR_UNAVAILABLE", message: "missing binary" } }]);
  const located = await locateHerdr([tui("hosted", "pane-1")], { client: herdr });

  assert.deepEqual(located.get("hosted"), {
    status: "unavailable",
    kind: "herdr-tui",
    paneId: "pane-1",
    reason: "herdr_unavailable",
    detail: "missing binary",
  });
});

const appLs = {
  spaces: [{
    id: "sp1",
    name: "api",
    tabs: [{ id: "tb1", name: "1", terminals: [{ terminal: "t3", pane: "p-a" }, { terminal: "t4", pane: "p-b" }] }],
  }],
};

test("resolves Herdr app terminals from one herdr-app ls", async () => {
  const tuiClient = client([]);
  const appClient = client([{ ok: true, data: appLs }]);
  const located = await locateHerdr([app("hosted", "t3"), app("gone", "t9")], { client: tuiClient, appClient, now: () => 7 });

  assert.deepEqual(tuiClient.calls, []);
  assert.deepEqual(appClient.calls, [["ls"]]);
  assert.deepEqual(located.get("hosted"), {
    status: "current",
    kind: "herdr-app",
    workspace: { id: "sp1", label: "api" },
    tab: { id: "tb1", label: "1" },
    paneId: "p-a",
    refreshedAt: 7,
  });
  assert.deepEqual(located.get("gone"), {
    status: "unavailable",
    kind: "herdr-app",
    paneId: "t9",
    reason: "pane_missing",
    detail: "The hosted Pi terminal is not shown in the Herdr window.",
  });
});

test("resolves TUI panes and Herdr app terminals side by side", async () => {
  const tuiClient = client([{ ok: true, data: snapshot("workspace-1", "Platform", "tab-1", "API") }]);
  const appClient = client([{ ok: true, data: appLs }]);
  const located = await locateHerdr([tui("tui", "pane-1"), app("app", "t4")], { client: tuiClient, appClient });

  const tuiLocation = located.get("tui");
  const appLocation = located.get("app");
  assert.equal(tuiLocation?.status === "current" && tuiLocation.workspace.id, "workspace-1");
  assert.equal(appLocation?.status === "current" && appLocation.paneId, "p-b");
});

test("marks Herdr app terminals unavailable when the window cannot be read", async () => {
  const appClient = client([{ ok: false, error: { code: "VALIDATION_ERROR", message: "no window" } }]);
  const located = await locateHerdr([app("hosted", "t3")], { appClient });

  assert.deepEqual(located.get("hosted"), { status: "unavailable", kind: "herdr-app", paneId: "t3", reason: "command_failed", detail: "no window" });
});
