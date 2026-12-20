import type { PaneHost } from "../host.ts";
import { locateHerdr } from "./location.ts";
import { currentHerdrHost, openHerdrAppPane, openHerdrTuiPane } from "./panes.ts";

/** Herdr, TUI and desktop app. The TUI joins its panes on the Pi session file; the app's terminal address is stable. */
export const herdrHost: PaneHost = {
  kinds: ["herdr-tui", "herdr-app"],
  name: "Herdr",
  detect: (env, pi) => {
    const host = currentHerdrHost(env);
    if (!host) return undefined;
    return host.kind === "tui"
      ? { pane: { kind: "herdr-tui", id: host.paneId }, ...(pi.sessionFile ? { sessionFile: pi.sessionFile } : {}) }
      : { pane: { kind: "herdr-app", id: host.terminalId } };
  },
  // The Herdr TUI always splits beside the caller; placement applies to the app.
  open: (from, launch) => from.kind === "herdr-app"
    ? openHerdrAppPane({ ...launch, terminalId: from.id })
    : openHerdrTuiPane(launch),
  locate: (sessions) => locateHerdr(sessions),
};

/** Outside any multiplexer, a project pane opens as the Herdr TUI would, as upstream always did. */
export function openOutsideAnyHost(launch: Parameters<PaneHost["open"]>[1]): Promise<string> {
  return openHerdrTuiPane(launch);
}
