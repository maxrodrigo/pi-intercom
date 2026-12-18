import test from "node:test";
import assert from "node:assert/strict";

import { visibleWidth } from "@earendil-works/pi-tui";
import { HandoverPicker, type HandoverPickerResult, type RemoteSessionLister } from "../ui/handover-picker.ts";
import { SessionListOverlay, type SessionListSelection } from "../ui/session-list.ts";
import type { SessionInfo } from "../types.ts";

const theme = { fg: (_name: string, text: string) => text, bold: (text: string) => text };
const KEYS: Record<string, string> = {
  "tui.select.up": "\x1b[A",
  "tui.select.down": "\x1b[B",
  "tui.select.confirm": "\r",
  "tui.select.cancel": "\x1b",
  "tui.input.tab": "\t",
  "tui.editor.deleteCharBackward": "\x7f",
};
const keybindings = {
  matches: (data: string, id: string) => KEYS[id] === data,
  getKeys: (id: string) => [id.split(".").pop()!],
};

function session(id: string, name: string, extra: Partial<SessionInfo> = {}): SessionInfo {
  return { id, name, cwd: `/work/${name}`, model: "model", pid: 1, startedAt: 0, lastActivity: 0, ...extra };
}

const self = session("self-0000", "planner");
const roster = [
  self,
  session("subagent-worker-run-1", "worker: You are the writer for lane x"),
  session("unnamed-00", "subagent-chat-unnamed", { runtimeFallbackAlias: true, lastActivity: 1 }),
  session("adapter-00", "adapter", { lastActivity: 2 }),
];
const noRemote: RemoteSessionLister = {
  listMachines: async () => assert.fail("remote listing must not run on open"),
  listAgents: async () => [],
};

function open(options: { lister?: RemoteSessionLister; preselectSessionId?: string } = {}) {
  const results: Array<HandoverPickerResult | undefined> = [];
  const picker = new HandoverPicker(
    { requestRender() {} } as any,
    theme as any,
    keybindings as any,
    { currentSession: self, sessions: roster, lister: options.lister ?? noRemote, preselectSessionId: options.preselectSessionId },
    (result) => results.push(result),
  );
  const press = (...keys: string[]) => keys.forEach((key) => picker.handleInput(KEYS[key] ?? key));
  return { picker, results, press, text: () => picker.render(88).join("\n") };
}

test("handover picker lists local peers without self or subagent children", () => {
  const { text, press, results } = open();
  assert.doesNotMatch(text(), /planner|You are the writer/);
  assert.match(text(), /adapter \(adapter-\)[\s\S]*subagent-chat-unnamed/);
  press("tui.select.confirm");
  assert.equal(results[0]?.target.kind === "local" && results[0].target.session.id, "adapter-00");
});

test("handover picker returns the next task typed in the task field", () => {
  const { press, results } = open({ preselectSessionId: "unnamed-00" });
  press("port", " the fix", "tui.select.confirm");
  assert.deepEqual(results, [{ target: { kind: "local", session: roster[2] }, goal: "port the fix" }]);
});

test("handover picker accepts pasted and Kitty-encoded next-task text", () => {
  const { press, results } = open();
  press("tui.input.tab", "\x1b[200~port the fix\x1b[201~", "\x1b[32u", "\x1b[97u", "tui.select.confirm");
  assert.equal(results[0]?.goal, "port the fix a");
});

test("session list starts a handover on plain or Kitty-encoded h and messages on Enter", () => {
  for (const [key, action] of [["h", "handover"], ["\x1b[104u", "handover"], ["\r", "message"]] as const) {
    const selections: Array<SessionListSelection | undefined> = [];
    new SessionListOverlay(theme as any, keybindings as any, self, [roster[3]!], (selection) => selections.push(selection)).handleInput(key);
    assert.deepEqual(selections, [{ session: roster[3], action }], key);
  }
});

test("handover picker fetches other machines on demand and targets a remote session by id", async () => {
  const sessionId = "00000000-0000-4000-8000-000000000001";
  const lister: RemoteSessionLister = {
    listMachines: async () => [
      { label: "workmac", target: "10.0.0.1", enabled: true },
      { label: "macmini", target: "10.0.0.2", enabled: true },
      { label: "off", target: "10.0.0.3", enabled: false },
    ],
    listAgents: async (machine) => {
      if (machine.label === "macmini") throw new Error(`Saved Herdr machine "macmini" is unreachable: ${"slow ".repeat(20)}end-of-error.`);
      return [{ name: sessionId, sessionId, cwd: "/work/remote", status: "idle" }];
    },
  };
  const { press, results, text } = open({ lister });
  press("tui.select.down", "tui.select.down", "tui.select.down", "tui.select.confirm");
  await new Promise((resolve) => setImmediate(resolve));

  assert.match(text(), /00000000@workmac · idle/);
  assert.match(text(), /Saved Herdr machine "macmini" is unreachable/);
  assert.match(text(), /end-of-error\./, "long machine errors wrap instead of being cut off");
  assert.doesNotMatch(text(), /off/);
  press("tui.select.down", "tui.select.confirm");
  assert.deepEqual(results, [{ target: { kind: "remote", target: `${sessionId}@workmac` }, goal: undefined }]);
});

test("handover picker keeps the highlighted remote session when an earlier machine answers later", async () => {
  let answerSlow: (agents: Array<{ name: string }>) => void = () => {};
  const lister: RemoteSessionLister = {
    listMachines: async () => [
      { label: "slow", target: "10.0.0.1", enabled: true },
      { label: "fast", target: "10.0.0.2", enabled: true },
    ],
    listAgents: (machine) => machine.label === "fast"
      ? Promise.resolve([{ name: "fast-agent" }])
      : new Promise((resolve) => { answerSlow = resolve; }),
  };
  const { press, results } = open({ lister });
  press("tui.select.down", "tui.select.down", "tui.select.down", "tui.select.confirm");
  await new Promise((resolve) => setImmediate(resolve));
  press("tui.select.down");
  answerSlow([{ name: "slow-agent" }]);
  await new Promise((resolve) => setImmediate(resolve));
  press("tui.select.confirm");
  assert.deepEqual(results, [{ target: { kind: "remote", target: "fast-agent@fast" }, goal: undefined }]);
});

test("handover picker renders lines at the declared overlay width", () => {
  const { picker, press } = open();
  for (const focus of ["list", "task"]) {
    for (const width of [1, 2, 20, 50, 88, 120]) {
      for (const line of picker.render(width)) assert.equal(visibleWidth(line), Math.min(width, 88), `${focus} ${width}`);
    }
    press("tui.input.tab", "a long next task that does not fit in a narrow overlay");
  }
});

test("handover picker shows a Rex peer's location in Rex's short IDs", () => {
  const rexPeer = session("rex-peer-0", "rex-worker", {
    lastActivity: 3,
    hostPane: { kind: "rex", id: "block:01a285b2-77b1-715e-b9b6-c628219609cf" },
    hostLocation: {
      status: "current",
      kind: "rex",
      workspace: { id: "session:01a28059-1157-7071-b97e-fb8a05158c70", label: "inbox" },
      tab: { id: "window:01a285b2-77bb-7a54-8d70-cf63a231b0bc", label: "Window a231b0bc" },
      paneId: "block:01a285b2-77b1-715e-b9b6-c628219609cf",
      refreshedAt: 1,
    },
  });
  const picker = new HandoverPicker(
    { requestRender() {} } as any,
    theme as any,
    keybindings as any,
    { currentSession: self, sessions: [self, rexPeer], lister: noRemote },
    () => {},
  );
  assert.match(picker.render(88).join("\n"), /inbox \[158c70\] \/ Window a231b0bc \[31b0bc\] \/ 9609cf/);

  // Long labels are cut in the middle, and every ID stays on the row.
  const longLabels = { ...rexPeer, hostLocation: { ...rexPeer.hostLocation!, workspace: { id: "session:01a28059-1157-7071-b97e-fb8a05c8cbb3", label: "mstack-auto-mode-release-train" }, tab: { id: "window:01a285b2-77bb-7a54-8d70-cf63a25fd0bf", label: "software-release-coordination-service" } } } as SessionInfo;
  const long = new HandoverPicker({ requestRender() {} } as any, theme as any, keybindings as any, { currentSession: self, sessions: [self, longLabels], lister: noRemote }, () => {});
  // Both ends of each long label stay, with the middle cut.
  assert.match(long.render(88).join("\n"), /mstack-auto…lease-train \[c8cbb3\] \/ software-re…ion-service \[5fd0bf\] \/ 9609cf/);

  // A row that fits keeps its labels whole, as Herdr's did before.
  const herdrPeer = session("herdr-peer-0", "herdr-worker", {
    lastActivity: 4,
    hostPane: { kind: "herdr-tui", id: "w1:p1" },
    hostLocation: { status: "current", kind: "herdr-tui", workspace: { id: "w1", label: "Mobile sync release train" }, tab: { id: "w1:t1", label: "Review" }, paneId: "w1:p1", refreshedAt: 1 },
  });
  const herdr = new HandoverPicker({ requestRender() {} } as any, theme as any, keybindings as any, { currentSession: self, sessions: [self, herdrPeer], lister: noRemote }, () => {});
  assert.match(herdr.render(88).join("\n"), /Mobile sync release train \[w1\] \/ Review \[w1:t1\] \/ w1:p1/);
});
