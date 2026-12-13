# OpenSky data handling

Updated 13 December 2026 for runtime 1.9.1 / native API 1.3.0 and UI build 1.4.7.

The bootstrap checks for known apps, command-line tools and client configuration paths. It registers the local MCP launcher for supported agents and the native messaging host for detected Chrome. Use `--no-connect` to opt out. When editing existing T3 Code, Cursor, Gemini CLI, Antigravity or OpenCode JSON files, setup saves private, owner-readable originals under `~/.local/share/opensky/client-backups` by default. These files may contain other providers’ secrets. Keep them private. You can remove backups when you no longer need to restore those settings. Codex and Claude use their own registration tools when available.

When connecting installed agents, setup can check Claude Code and Cursor CLI sign-in through their own status commands. Only a signed-in, signed-out or unknown indicator is returned. A preview skips login probes. Setup refreshes recognised browser instructions in existing OpenSky skills and keeps private originals under `client-backups`. Local additions outside those sentences are preserved during this refresh. Claude’s separate skill installation retains its own backup.

A local native-paused marker remembers an explicit pause across restarts. Resume clears it.

Cooperation notifications contain mode, availability, reason and scheduling guidance only. They do not contain input contents, page data or target names. Connected MCP clients may display or retain these notifications under their own settings.

OpenSky is a local macOS control engine. There is no developer upload endpoint, outbound telemetry or OpenSky cloud relay. Native control uses authenticated loopback RPC; MCP communicates with the connected agent over standard input/output. Apple Vision OCR runs on the Mac. Optional local activity counters support the menu-bar activity view; they are not sent to OpenSky's developers.

Guided onboarding uses a short-lived loopback web page with an unpredictable setup path, same-origin action checks and a fixed list of setup actions. It exposes readiness and agent configuration, never the desktop-control token. Optional Chrome integration saves a local enabled/verified timestamp and returns tab metadata to the connected agent when requested; it is off until explicit setup.

The optional OpenSky Browser extension uses Chrome's debugger interface and a local native-messaging host. Its broker binds authenticated IPv4 loopback (43822 by default) and an owner-only Unix socket. It has no OpenSky remote relay. The extension stores a random profile ID and pause preference locally, and workflow tab ownership in Chrome session storage. Requested tab metadata, page text/control values (password field values are redacted), upload filenames and screenshots are returned to the connected agent. Upload bytes go to the selected website through normal Chrome requests. This is broad browser access; install it only in a profile you authorize the agent to use. Uninstalling the native host does not remove the extension from Chrome.

## What persists on your Mac

- Instrumented MCP, CLI and SDK clients save aggregate local counters in owner-only `$OPENSKY_HOME/agent-activity` files: a random client ID, process ID, known client category, interface, fixed operation name, last outcome, mode waits, request timing, numeric daily totals and fifteen one-minute count buckets. The tray saves a daily count of observed Desktop handoffs in desktop-handoffs.json. Request parameters, URLs, app/window titles, typed text, passwords, filenames, screenshots, outputs and error messages are not recorded in these files. Files use owner-only permissions. Records older than 48 hours are ignored and pruned during periodic maintenance. Setting `OPENSKY_ACTIVITY=0` in a client process disables its recording. Deleting the directory resets the counters. Querying `agent_activity` explicitly returns the aggregate view to the connected agent.

- Requested screenshots are written under `$OPENSKY_HOME/screenshots` (default `~/.local/share/opensky/screenshots`). The directory is owner-only and completed files use owner-only permissions. There is currently no automatic retention limit; captures remain until deleted.
- A local control token, installation manifest and daemon diagnostics persist under the same runtime directory. Never share the token. Diagnostic files are not a workflow transcript, but errors may include local paths or operational details.
- Owner-selected auto cooperation uses passive native event monitors while auto is selected, or briefly while native pointer feedback needs activity awareness, with existing Accessibility access. The activity callback reads event-source metadata to ignore tagged OpenSky events; it does not read typed characters, key codes or pointer coordinates. An owner-only `user-activity.json` contains aggregate idle duration, sample time and service identity, refreshed every 250 ms. It has no remote endpoint or history of input events. Unknown/software input counts conservatively as external. Outside auto mode, a short feedback lease removes the activity monitors after visual feedback ends. Native feedback reads window bounds and stacking metadata to avoid covered/focused areas; it does not capture a screen to compute the mask. Emergency pause remains independent.
- Explicit demos and tests can save their own local results. Agents may create task records, screenshots or exports outside the runtime directory.
- Normal app/browser effects persist according to those apps: edited documents, browser history, downloads, clipboard interactions, site accounts and form submissions.

To reduce capture storage, use targeted Accessibility queries or `get_app_state({app, include_screenshot:false, include_ocr:false})` when visual context is unnecessary. Delete captures after use when no client needs their file paths. Uninstall deliberately preserves captures, credentials and client settings; remove retained data separately when no longer needed. Backups and folders synced by other software may keep additional copies.

## What leaves the engine

OpenSky returns requested app text, control details and screenshot paths through the CLI/SDK. MCP can also return screenshot image bytes. The connected agent can therefore receive sensitive on-screen content and may send it to a model provider or retain it in logs/history according to its settings. Running OpenSky locally does not make the agent or model local.

Browser and app actions communicate with their normal services. Data entered into a website goes to that website. Requested scripts can also read, write or communicate as the Mac owner; they are not limited to loopback by this control transport.

## Compliance statements

These are product data-handling facts, not a GDPR certification or a claim that no data is stored or transferred. Compliance depends on the actual workflow, information processed, authority to process it, retention and connected providers. Local processing and reduced capture use can support data minimisation, but do not establish compliance on their own. See the [ICO's data protection by design and default guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/accountability-and-governance/guide-to-accountability-and-governance/data-protection-by-design-and-by-default/).

For the control access boundary, see [the security model](SECURITY.md).

The shared cooperation file may record the writing process and parent process IDs, alongside its existing update time, to help diagnose mode changes from overlapping local clients. These are local diagnostic metadata; no keystrokes or pointer coordinates are added.

The menu-bar mode indicator passively reads the existing local cooperation preference and aggregate activity record. Its cloud expression shows effective behavior and pause; the panel explains temporary turns without collecting event contents, starting a new monitor, or reading other apps. Client-statistics polling still stops when the panel closes.

Browser handoff messages stay in Chrome’s local extension session state and are shown in the popup for the matching tab. Keep them free of passwords and other sensitive details. Snapshot deltas use recent observations in the extension and expire with the current tab/frame snapshot.

The optional Cua Driver preview delegates one window capture or background click to a separately configured local daemon. OpenSky keeps preview images in its private runtime folder and prunes expired images during later captures. Cua has its own privacy settings and telemetry controls. [Cua telemetry documentation](https://cua.ai/docs/cua-sdk/concepts/telemetry)
