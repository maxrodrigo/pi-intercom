import test from "node:test";
import assert from "node:assert/strict";
import { normalizeRoster, publishedHostFields, registrationHostFields, withLocations } from "./host-fields.ts";
import { isSessionInfo, isSessionRegistration } from "./protocol.ts";
import type { HostLocation, SessionInfo, SessionRegistration } from "../types.ts";

function session(id: string, extra: Partial<SessionInfo> = {}): SessionInfo {
  return { id, name: id, cwd: "/repo", model: "test", pid: 1, startedAt: 1, lastActivity: 1, ...extra };
}

function registration(extra: Partial<SessionRegistration> = {}): SessionRegistration {
  return { cwd: "/repo", model: "test", pid: 1, startedAt: 1, lastActivity: 1, ...extra };
}

const herdrCurrent: HostLocation = {
  status: "current", kind: "herdr-tui", workspace: { id: "w1", label: "API" }, tab: { id: "t1", label: "Review" }, paneId: "p9", refreshedAt: 5,
};
const rexCurrent: HostLocation = {
  status: "current", kind: "rex", workspace: { id: "session:a", label: "inbox" }, tab: { id: "window:a", label: "E2E" }, paneId: "block:a", refreshedAt: 5,
};

test("a client registers both field sets, and the session file only for the broker", () => {
  assert.deepEqual(registrationHostFields({ pane: { kind: "herdr-tui", id: "p1" }, sessionFile: "/s.jsonl" }),
    { hostPane: { kind: "herdr-tui", id: "p1" }, herdrPaneId: "p1", herdrSessionPath: "/s.jsonl" });
  assert.deepEqual(registrationHostFields({ pane: { kind: "herdr-app", id: "t3" } }), { hostPane: { kind: "herdr-app", id: "t3" }, herdrTerminalId: "t3" });
  assert.deepEqual(registrationHostFields({ pane: { kind: "rex", id: "block:a" } }), { hostPane: { kind: "rex", id: "block:a" } });
  assert.deepEqual(registrationHostFields(undefined), {});
});

test("the broker publishes the same pane whichever field set a client sent, and only its kind and ID", () => {
  // An older client sends only the Herdr fields.
  assert.deepEqual(publishedHostFields(registration({ herdrPaneId: "p1", herdrSessionPath: "/s.jsonl" })), { hostPane: { kind: "herdr-tui", id: "p1" }, herdrPaneId: "p1" });
  assert.deepEqual(publishedHostFields(registration({ herdrTerminalId: "t3" })), { hostPane: { kind: "herdr-app", id: "t3" }, herdrTerminalId: "t3" });
  // A newer client's hostPane: anything else in it stays out of the public roster.
  const sneaky = { kind: "rex", id: "block:a", sessionFile: "/private.jsonl" } as SessionRegistration["hostPane"];
  assert.deepEqual(publishedHostFields(registration({ hostPane: sneaky })), { hostPane: { kind: "rex", id: "block:a" } });
  assert.deepEqual(publishedHostFields(registration()), {});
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

test("a newer client reads an older broker's Herdr fields as hostPane and hostLocation", () => {
  const { kind: _kind, ...herdrLocation } = herdrCurrent;
  const [old, gone, plain, current] = normalizeRoster([
    session("old", { herdrPaneId: "p1", herdrLocation }),
    session("gone", { herdrTerminalId: "t3", herdrLocation: { status: "not_hosted" } }),
    session("plain", { herdrLocation: { status: "not_hosted" } }),
    session("new", { hostPane: { kind: "rex", id: "block:a" }, hostLocation: rexCurrent }),
  ]);
  assert.deepEqual([old!.hostPane, old!.hostLocation], [{ kind: "herdr-tui", id: "p1" }, herdrCurrent]);
  assert.deepEqual([gone!.hostPane, gone!.hostLocation], [{ kind: "herdr-app", id: "t3" }, undefined]);
  assert.deepEqual(plain, session("plain", { herdrLocation: { status: "not_hosted" } }));
  assert.deepEqual(current!.hostLocation, rexCurrent);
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

test("a Herdr host_error reaches older clients as command_failed, so their roster still validates", () => {
  const herdr = session("herdr", { hostPane: { kind: "herdr-tui", id: "p1" }, herdrPaneId: "p1" });
  const broken: HostLocation = { status: "unavailable", kind: "herdr-tui", paneId: "p1", reason: "host_error", detail: "TypeError: boom" };
  const [listed] = withLocations([herdr], new Map([["herdr", broken]]));
  // Newer clients see the host_error; older ones a reason their validator knows.
  assert.deepEqual(listed!.hostLocation, broken);
  assert.deepEqual(listed!.herdrLocation, { status: "unavailable", paneId: "p1", reason: "command_failed", detail: "TypeError: boom" });
  assert.equal(isSessionInfo(listed), true);
  const { hostLocation: _newer, ...asOlderClientsCheck } = listed!;
  assert.equal(isSessionInfo(asOlderClientsCheck), true);
});
