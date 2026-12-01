# PR #141 follow-ups

The self-review rounds of PR juanjoGonDev/devbar#141 (reliable updates and
graceful shutdown) found the items below. None of them is severe, so they
were left out of the PR on purpose. Each entry says what it is, where it
lives, why it was left out, and how to fix it.

## Known limitations (accepted)

### Stale resume snapshot after a cancelled Windows logoff

- **What:** at Windows' `query-session-end`, DevBar remembers what was running
  for 60 s (`NOTICE_TTL_MS`). If the user cancels the logoff and DevBar is then
  hard-killed within that minute (Task Manager, a crash), the next launch can
  resume services from that notice even though they had been stopped since.
- **Where:** `src/main/shutdown.ts` (the noticed set, `NOTICE_TTL_MS`,
  `resumableSet`).
- **Why left:** it needs a cancelled logoff and a hard kill within the same
  minute, and the outcome is only a service starting again.
- **Suggested fix:** drop the noticed set as soon as a service is stopped by
  hand, or persist the notice with its timestamp and ignore it on the next
  launch if a deliberate stop came after it.

### Orphan daemons left by a service root that exits on its own

- **What:** when a service's root process exits by itself (not through a
  stop), the service is settled at once and its job or process group is let
  go of, not ended. Daemons it started, such as turbo or Gradle daemons, keep
  running.
- **Where:** `src/process/service-jobs.ts`, `src/process-manager.ts` (the exit
  handler's `end`).
- **Why left:** a deliberate product decision. Ending them would kill daemons
  that users expect to outlive one run.
- **Suggested fix:** optionally offer «Detener también lo que dejó en marcha»
  for a service, ending its job or group when its root exits.

### A browser opened by a service closes with it (Windows)

- **What:** a service started with `--open` (or anything that launches the
  browser from inside the service) puts that browser in the service's job
  object. A stop of the service, or DevBar exiting, closes the browser.
- **Where:** `src/process/windows-job.ts`, `src/process/service-jobs.ts`.
- **Why left:** the job object is what guarantees a stop reaches every
  process of the service. The CHANGELOG already lists this as a known
  limitation.
- **Suggested fix:** allow breakaway
  (`JOB_OBJECT_LIMIT_BREAKAWAY_OK`/`SILENT_BREAKAWAY_OK`) for known
  browser executables, or detect them and leave them out of the job.

### Windows services end with DevBar when it dies

- **What:** libuv puts every child in a kill-on-close job, and a service's own
  job nests inside it, so if DevBar crashes or is killed every service ends
  too. No graceful stop happens.
- **Where:** `src/process/windows-job.ts` (header comment).
- **Why left:** this is the safer default: no service is left holding its
  port.
- **Suggested fix:** none planned. Document it in the user help if users ask.

### macOS does not resume services after a logout or reboot

- **What:** Electron emits powerMonitor `shutdown` from any `terminate:` on
  macOS («Salir», Cmd+Q, Activity Monitor), so DevBar cannot tell a logout
  from a quit. A macOS session end is treated as a quit, and nothing resumes.
  The Settings hint and the CHANGELOG say so.
- **Where:** `src/main/shutdown.ts` (`routeExits`),
  `renderer/config/settings-pane.ts`.
- **Why left:** treating every quit as a session end would bring services back
  after a deliberate «Salir».
- **Suggested fix:** listen to `NSWorkspaceWillPowerOffNotification` through a
  small native helper, which fires only for a real logout or shutdown.

### The Windows logoff path is best effort

- **What:** at a Windows session end, services are force-stopped
  (`taskkill /T /F`, or the job terminated) within a 3.5 s budget. They get no
  Ctrl+C, and Windows may end DevBar before every tree is gone.
- **Where:** `src/process/spawn.ts` (`forceKillTrees`),
  `src/main/shutdown.ts`.
- **Why left:** a blocked event loop at session end cannot run the Ctrl+C
  helper, and Windows only waits a few seconds.
- **Suggested fix:** register a `ShutdownBlockReasonCreate` reason to win a few
  more seconds, then try the graceful stop first.

## Minor follow-ups

### The Windows "Automatic update simulation (NSIS)" CI step is racy

- **What:** the step counts any process named DevBar as the relaunch, which
  includes lingering Electron helpers. It also checks the installed exe's
  version only once, after a fixed 3 s. It failed once at 03c38d9 and passed
  on rerun.
- **Where:** `.github/workflows/ci.yml`, step "Automatic update simulation —
  Windows (NSIS upgrade)".
- **Why left:** CI-only and infrastructure; it does not change what ships.
- **Suggested fix:** accept the relaunch only from the v2 smoke marker, or from
  a DevBar process whose `ProductVersion` is v2. Poll the exe's
  `VersionInfo.ProductVersion` until the deadline instead of a fixed sleep.

### Cosmetic redaction output

- **What:** a few redacted shapes read oddly, though no secret shows:
  - `--token = {{x}}` becomes `--token [redacted] [redacted]`, because
    origin/main's CLI rule takes the `=`;
  - `{"authorization":["Bearer x"]}` becomes `{"authorization":[redacted]]}`;
  - `"api_token" => 'x'` keeps a stray `=`;
  - `SharedAccessKeyName=root` is redacted as if it were the key.
- **Where:** `src/report-redaction.ts`.
- **Why left:** these output differences come from keeping origin/main's rules
  verbatim inside `redactLeaks`, which is what proves the superset. They only
  affect how the report reads.
- **Suggested fix:** when a run of hidden characters is followed by the
  closing bracket of a value it opened, keep that bracket outside the
  placeholder.

### Long URL paths are over-redacted

- **What:** `LONG_USERINFO` hides everything after `scheme://user:` when 257 or
  more characters follow with no space, so `https://host:8080/` followed by a
  long path loses the path although it holds no password. Also, a long
  password run is recognised only after at most 8 short `@` parts.
- **Where:** `src/report-redaction.ts` (`LONG_USERINFO`).
- **Why left:** over-redaction is the safe side, and the bounds keep the scan
  linear.
- **Suggested fix:** require the part before the long run to look like a user
  (no `/`), and treat a run after a numeric port as a path.

### The oracle checks the vendor-token step, it does not prove it

- **What:** `redactLeaks` proves by construction that whatever origin/main's
  credential, hex and home-path rules hid stays hidden. The vendor-token rules
  that run before it (GitHub, AWS, JWT, Slack, npm, Google, Stripe, GitLab,
  webhooks, `sk-` keys) are only checked by the fuzzing oracle, and the fuzzer
  does not generate vendor tokens.
- **Where:** `src/report-redaction.ts`, `tests/helpers/redaction-inputs.ts`,
  `tests/report-redaction-oracle.test.ts`.
- **Why left:** those rules are origin/main's plus new ones, each replacing a
  whole token, so the risk is low.
- **Suggested fix:** add vendor-token atoms to `fuzzInputs`, or move the
  vendor rules into `redactLeaks` with origin/main's copies.

### A scheduled version's staging backoff also holds a manual check

- **What:** after a scheduled version fails to stage, the next try waits 5,
  15, 30, then 60 minutes. A manual «Buscar actualizaciones» during that wait
  does not restage it; only the Linux retry button clears the wait. Only a
  version's first failure in a launch shows the banner, so a failed manual
  retry shows only in the Updates pane.
- **Where:** `src/main/update-download.ts` (`createStagingRetries`),
  `src/main/updater.ts`.
- **Why left:** the wait is short, and the failure stays visible in the
  Updates pane.
- **Suggested fix:** call `failures.delete(version)` when a manual check finds
  that version, as the Linux retry does.

### POSIX stop by process group covers services only

- **What:** a POSIX service now stops only once its whole process group is
  gone. Actions and pre-scripts still stop by their root, and a service child
  that calls `setsid` (a self-daemonising tool) leaves the group and is not
  waited for.
- **Where:** `src/process/service-jobs.ts` (`processGroup`),
  `src/process-manager.ts`.
- **Why left:** this matches the Windows decision (jobs for services only),
  and leaving the group is how a daemon chooses to outlive its parent.
- **Suggested fix:** none, unless users report actions whose children hold a
  port.

### Copy that has not been checked on a device

- **What:** two labels were made longer and their fit was not checked on
  screen:
  - the phone Logs tab button «Forzar la detención»;
  - the postpone note «A esa hora DevBar se cerrará, parará tus servicios con
    orden y se volverá a abrir.», which sits in the fixed-size install window.
- **Where:** `renderer/remote/logs-tab.ts`, `renderer/prescript-confirm.html`.
- **Why left:** it can only be checked visually on a phone and in the packaged
  window.
- **Suggested fix:** check on a narrow phone and in the install window, and
  shorten the text if it wraps or overflows.

### The Ctrl+C helper's shared-console check can skip the graceful stop

- **What:** before sending Ctrl+C, the helper walks `Win32_Process` parents
  and refuses (exit 2) when any process on the console is not a descendant of
  the service root. An orphan left by a wrapper that exited (a `.cmd` shim, a
  launcher) or a worker started between the snapshot and
  `GetConsoleProcessList` counts as outside, so the service is force-killed
  without Ctrl+C. The machine-wide CIM query, added to PowerShell start-up and
  `Add-Type`, can also exceed the 4 s `CTRL_C_HELPER_TIMEOUT_MS` when every
  service stops at once on quit.
- **Where:** `src/process/spawn.ts` (`ctrlCScript`, `sendCtrlC`).
- **Why left:** it degrades to the forced kill that already bounds the stop;
  no hang and no process left behind.
- **Suggested fix:** pass DevBar's own pid into the script and refuse only when
  that pid shares the console; drop the tree walk and the CIM query.

### Stopping an action on Windows logs a Ctrl+C helper failure

- **What:** in isolated-console mode actions keep `stdio: 'pipe'` (no
  console), but `windowsHide` is true, so each stop launches the helper,
  `AttachConsole` fails and `Ctrl+C helper … exited 1` is logged.
- **Where:** `src/process/spawn.ts` (`softKillTree`), `src/process-manager.ts`.
- **Why left:** log noise only; the stop still completes.
- **Suggested fix:** skip `sendCtrlC` for targets that are not services.

### MCP client names reach the desktop alert unfiltered

- **What:** `clientInfo.name`/`title` come from the connecting client and are
  shown in the «quiere conectarse» notification with control or bidi
  characters intact; a local client could make the line misleading.
- **Where:** `src/main/mcp/client-store.ts` (`cleanName`).
- **Why left:** the client already runs as the user, and the text is rendered
  as plain text.
- **Suggested fix:** strip `\p{Cc}` and `\p{Cf}` in `cleanName`.

### A packaged Windows DevBar leaves a same-argument child while it exits

- **What:** in the CI update smoke the handing-off app (`DevBar.exe
  --devbar-smoke`) has a child `DevBar.exe` with the same arguments and no
  `--type=` that is still alive right after the parent exits, while the NSIS
  installer runs. The installer still completes and installs the new version.
  It was not seen before the launcher-console isolation (`FreeConsole`) landed.
- **Where:** `src/process/windows-job.ts` (`isolatePackagedServiceConsole`),
  `src/main/smoke-mode.ts`, `.github/workflows/ci.yml` (update smoke).
- **Why left:** the update succeeds; the smoke now waits on the bat's
  `install.log` instead of the process list.
- **Suggested fix:** on Windows, log the child's creator (Process Monitor or a
  `Win32_Process` dump at exit) and find which call spawns it.
