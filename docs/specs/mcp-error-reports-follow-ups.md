# MCP temporary items and error reports: follow-ups

The self-review of the branch that adds temporary MCP items, the
«… ha detectado …» notices and `report_devbar_problem` found the items below.
None is severe, so they were left out on purpose. Each entry says what it is,
where it lives, why it was left out, and how to fix it.

## Report notices

### A gh outcome is painted on whatever report the dialog shows

- **What:** gh is publishing report A. The user opens another report B, from a
  notice or from «Reportar un fallo». When gh answers, «Issue creado…» is shown
  on B and B's GitHub button stays locked.
- **Where:** `renderer/report-modal.ts` (`runAction` sets `createdFrom =
previewBody` when the answer arrives).
- **Why left:** it needs a second report opened during the seconds gh takes.
  The issue that was created is the right one; only the dialog's status is wrong.
  The same holds across a config window closed and reopened while gh runs: the
  new window's second publication shares the first one's result
  (`src/main/ipc/report-ipc.ts`, `ghReport`).
- **Suggested fix:** capture the preview (and subject) when «Publicar» is
  clicked, and lock or paint only a dialog that still shows that report.

### A notice clicked during the review replaces the draft

- **What:** while the user edits the gh review of one report, clicking another
  notice (or «Reportar…» in the tray) reloads the dialog with the new report.
  The user's edits are lost.
- **Where:** `renderer/config/sidebar-nav.ts` (`report:` goto),
  `renderer/report-modal.ts` (`openReportModal`).
- **Why left:** it needs a click on a second notice in the middle of a review.
- **Suggested fix:** while the review is open with edits, keep the draft and
  say that another report is waiting, or ask before replacing it.

### Environmental errors are offered as DevBar bugs

- **What:** any `console.error` can raise a notice. That includes an offline
  update check (`[updates] check-failed`) and a user's command that fails to
  start (`autoStart failed … spawn ENOENT`).
- **Where:** `src/main/problem-reports.ts` (`errorRecorded`), and the callers
  in `src/main/update-phase.ts`, `src/main/startup.ts` and
  `src/main/schedule-runner.ts`.
- **Why left:** the request was to offer to report any error DevBar records.
  The rate limits keep it from nagging.
- **Suggested fix:** log the failures that are not DevBar's with
  `console.warn`, or let `errorRecorded` skip known environmental sources.

### One failed update download raises two notices

- **What:** a download failure logs an error, which raises the error notice,
  and the updater then shows its own banner.
  - With native notifications, the user gets two for one event.
  - With the custom banner, the second banner replaces the first one, which
    still counts as notified.
- **Where:** `src/main/updater.ts`, `src/main/notification-banner.ts`.
- **Why left:** the failure is still listed in the tray, and the update banner
  says what happened.
- **Suggested fix:** skip the error notice for failures that raise their own
  banner, or count the gap only once a notice was actually displayed.

### Assistant reports are not deduplicated

- **What:** an assistant can propose the same report every 5 minutes, for
  example in each new conversation.
- **Where:** `src/main/problem-reports.ts` (`assistantProposed`).
- **Why left:** each one needs the user's review anyway, and the gap bounds it.
- **Suggested fix:** dedupe by normalized title per client per run.

### Misleading answer when no notice can be shown

- **What:** while DevBar quits, or in smoke mode, `report_devbar_problem` tells
  the assistant that it reported something recently, but nothing was shown.
- **Where:** `src/main/problem-reports.ts`,
  `src/main/mcp/tools/report-tools.ts`.
- **Why left:** it only happens while DevBar is closing.
- **Suggested fix:** return a reason (`shown`, `too_soon`, `unavailable`) and
  answer each one with its own message.

### Untrusted text in the proposed issue title

- **What:** the body shows an assistant's text, or an error's, only as code.
  The proposed title carries it as plain text, so `@user`, `#123`, `[x](url)`
  and bidi or zero-width characters reach the title.
- **Where:** `src/report-issue.ts` (`issueTitle`).
- **Why left:** the user reviews and can edit the title before anything is
  published.
- **Suggested fix:** clean the subject text for the title the way
  `clientLabel` does, and strip `\p{Cf}`.

### A client name like `www.example.com` becomes a link

- **What:** `clientLabel` keeps dots, and GitHub autolinks `www.` names inside
  the assistant note.
- **Where:** `src/report-issue.ts` (`clientLabel`).
- **Why left:** the name is the one the user approved, and it is reviewed.
- **Suggested fix:** break a leading `www.`, or drop dots from the label.

### `report_devbar_problem` sits in the read scope

- **What:** any approved client with read access can raise a notice that names
  itself and queue a draft, although the tool is not read-only.
- **Where:** `src/main/mcp/tools/report-tools.ts` (`scope: 'read'`).
- **Why left:** it publishes nothing and is rate limited, and read is the scope
  every approved assistant has, which is the point of the tool.
- **Suggested fix:** a dedicated scope, or a line in Settings › MCP saying that
  read includes proposing reports.

### Windows drops the pre-filled body for long subjects

- **What:** the subject's text is not shortened for the URL. On Windows (2000
  characters), an error with a stack trace or an assistant description over
  about 1000 characters opens GitHub with the title alone. The full report is
  on the clipboard, and the dialog says so.
- **Where:** `src/report-issue.ts` (`subjectSections`, `prepareIssueReport`).
- **Why left:** the existing clipboard fallback covers it, and gh is not
  affected.
- **Suggested fix:** shorten the subject in the URL body only, as the log tail
  and the problems are.

### A long typed title can exceed the Windows URL limit

- **What:** `reviewedIssueUrl` fits the body but not the title. On Windows,
  gh's fallback with a 256-character title of 3-byte characters builds a URL
  past `openExternal`'s limit.
- **Where:** `src/report-issue.ts` (`issueUrl`, `reviewedIssueUrl`).
- **Why left:** it needs gh to fail and an unusually long non-Latin title.
- **Suggested fix:** shorten the encoded title to the platform's budget.

### A report forgotten between its preview and its send goes out plain

- **What:** if the report a dialog shows is pushed out of main's bound while
  the dialog is open, «Copiar» and the browser flow send a plain report
  instead. gh is not affected: it publishes the reviewed text.
- **Where:** `src/main/ipc/app-ipc.ts` (`subject(...)` looked up again at send
  time), `src/main/problem-reports.ts` (`offer`).
- **Why left:** it needs 20 more reports of the same kind while the dialog is
  open, and reports the user already dealt with go first.
- **Suggested fix:** answer an error for a report id main no longer knows,
  instead of falling back to a plain report.

### Over the bound, a pending report can be pushed out

- **What:** when 20 reports of one kind are all pending, a 21st pushes out
  the oldest. Its tray entry and its text go without the user sending or
  dismissing it.
- **Where:** `src/main/problem-reports.ts` (`offer`, `forget`).
- **Why left:** it needs 20 unsettled reports of one kind. Reports the user
  already dealt with go first, and keeping every pending one would leave the
  list unbounded.
- **Suggested fix:** never evict a pending report; refuse or merge new ones
  past a larger hard cap instead.

### A forgotten error can be notified again

- **What:** when an error's report is pushed out of the bound, its key is
  forgotten too. If the same error comes back after the 30-minute gap, it is
  notified again in the same run.
- **Where:** `src/main/problem-reports.ts` (`forget`).
- **Why left:** a deliberate trade-off. It keeps the deduplication map bounded,
  and a second notice needs 20 other distinct errors in between.
- **Suggested fix:** keep the notified keys in their own bounded set (for
  example the last few hundred), apart from the reports' text.

### Edits typed before the preview loads are replaced

- **What:** if the user opens «Editar» and types before `reportPreview`
  answers, the answer fills the title and the text over those edits.
- **Where:** `renderer/report-modal.ts` (`loadPreview`).
- **Why left:** the preview answers in milliseconds, before anyone types.
- **Suggested fix:** keep the fields disabled until the preview answers, or
  keep a field the user changed meanwhile.

### Copying a cleared editor copies the original report

- **What:** with the text cleared, «Copiar markdown» sends an empty body,
  main falls back to its own report, copies it, and the notice counts as sent.
- **Where:** `src/main/ipc/report-ipc.ts` (`app:copyReport`),
  `renderer/report-modal.ts` (copy handler).
- **Why left:** it needs the user to empty the editor and copy it anyway.
- **Suggested fix:** refuse an empty body that the dialog sent, as publishing
  does, and keep the fallback only for a body that was never sent.

### The Markdown preview differs from GitHub in two corners

- **What:** `_text_` inside inline code is shown as emphasis, and an HTML
  comment inside fenced code is dropped. GitHub shows both literally.
- **Where:** `renderer/md-mini.ts` (`inline`, `stripComments`).
- **Why left:** it only changes how the preview looks. What is published is
  the Markdown itself.
- **Suggested fix:** stash code spans before applying emphasis, and strip
  comments only outside fences.

### Edits after a failed preview are neither kept nor sent

- **What:** when `reportPreview` fails, the editor is still usable, but its
  text does not count as edited: Escape or a click outside closes the dialog,
  and «Abrir en GitHub» and «Copiar markdown» send main's own report instead.
- **Where:** `renderer/report-modal.ts` (`edited`, the GitHub and copy
  handlers).
- **Why left:** it needs the preview itself to fail.
- **Suggested fix:** track whether the user changed the editor apart from
  whether the preview loaded, and send authored text whenever it is valid.

### A reviewed title with a lone surrogate stops the publication

- **What:** a pasted title holding an unmatched UTF-16 surrogate makes
  `encodeURIComponent` throw. Neither gh nor the form is reached, and the
  dialog says it could not prepare the report.
- **Where:** `src/main/report-host.ts` (`reportIssue`).
- **Why left:** a keyboard cannot type one; only broken pasted text holds it.
- **Suggested fix:** replace `\p{Cs}` in the reviewed title and body with
  U+FFFD after redaction, as `safeSubject` does.

### Fence info strings such as `c++` are not recognized

- **What:** the preview only opens a code fence whose info string is a word,
  so ` ```c++ ` renders its content as Markdown.
- **Where:** `renderer/md-mini.ts` (`renderMarkdown`).
- **Why left:** DevBar's reports only use `text` fences; it only changes how
  the preview looks.
- **Suggested fix:** accept any info string without backticks after the
  fence marker, as CommonMark does.

### The tray strip hides which error it would dismiss

- **What:** the strip says «DevBar ha detectado un error» for every error, and
  the error's line is only a tooltip. Keyboard and screen-reader users cannot
  tell which one «Descartar el reporte» drops. After a dismiss, the focus goes
  back to the document.
- **Where:** `renderer/tray/report-strip.ts`.
- **Why left:** «Reportar…» shows the whole report before anything is sent.
- **Suggested fix:** show the error's line in the strip, as the update strip
  shows a failure's reason, and keep the focus on the strip's buttons when it
  repaints.

## Temporary items

### A workflow saved during a sweep can lose a pre-script step

- **What:** the sweep decides from one snapshot whether a temporary pre-script
  is still used. If a permanent workflow that uses it is saved while earlier
  removals are awaited, deleting the pre-script prunes that step silently. The
  same holds for a temporary `after_run` workflow started again during those
  awaits: it was counted as leaving, so it stays without its pre-script.
- **Where:** `src/main/mcp/temporary-items.ts` (`sweepNow`, `users`).
- **Why left:** it needs a save or a start to land during a sweep's awaits,
  and the step can be added back by editing the workflow.
- **Suggested fix:** re-read the workflows right before each pre-script
  deletion.

## Temporary item lifetimes

The review of the lifetimes (`temporary_until`, `temporary_seconds`), the
deadline timer, the launch and quit sweeps and `list_removed_temporary_items`
found these besides the severe ones fixed with it.

### A Windows logoff counts as the end of an `after_run` run

- **What:** at a logoff, Windows stops the services between
  `query-session-end` and `session-end`. Each stop reaches `ran()` as a run
  ending, so an `after_run` command goes although the user did not stop it.
- **Where:** `src/main/shutdown.ts` (the `noticed` logoff notice),
  `src/main/mcp/temporary-items.ts` (`ran` only ignores ends once the phase
  is `closed`).
- **Why left:** it needs a Windows logoff with an `after_run` command running;
  the command was temporary anyway.
- **Suggested fix:** close the phase, or hold run ends, from
  `query-session-end` until the logoff goes ahead or is cancelled.

### Leftover temporary services are resumed before the launch sweep

- **What:** after a crash, or a quit that missed its 5 s deadline, the
  services that were running are resumed at startup, shown in «Restaurados…»,
  and only then stopped and deleted by the launch sweep.
- **Where:** `src/main.ts` (`startup.resumeSavedServices()` runs before
  `startIfEnabled`), `src/main/mcp/mcp-control.ts` (`startIfEnabled` calls
  `temporary.launch()`).
- **Why left:** it needs a crash or a slow quit with a temporary service
  running, and the result is a short extra run.
- **Suggested fix:** skip ids listed in `temporary.json` when resuming, or
  sweep first.

### `temporary.json` is not written atomically

- **What:** a power cut in the middle of a write leaves an empty or truncated
  file. It parses as empty, so every listed item becomes permanent.
- **Where:** `src/main/mcp/local-endpoint.ts` (`save`).
- **Why left:** it predates this change and needs a crash during the write of
  a small file.
- **Suggested fix:** write to a temp file and rename it, as
  `src/error-journal.ts` does.

### A failed removal is forgotten

- **What:** an item is added to `done` before its removal answers. When the
  delete fails (a service that will not stop), the item is audited as an
  error and dropped from the list: it stays as a permanent item.
- **Where:** `src/main/mcp/temporary-items.ts` (`sweepNow`).
- **Why left:** it predates this change. Keeping the item needs a retry
  backoff, or a due item that keeps failing is retried on every wake-up.
- **Suggested fix:** have `remove` answer whether it succeeded, and keep the
  failed items with a growing delay before the next try.

### A corrupt `dueAt` or `seconds` reaches the timer

- **What:** `parse` spreads the raw entry and `lifetimeOf` only overrides the
  fields its lifetime uses, so an invalid `dueAt` or `seconds` it leaves out
  is kept, and `arm()` computes `NaN` from it.
- **Where:** `src/main/mcp/temporary-items.ts` (`parse`, `lifetimeOf`).
- **Why left:** only a hand-edited or corrupt file holds one.
- **Suggested fix:** build each item from the checked fields only.

### A sweep that cannot read the configuration retries at once

- **What:** when `port.snapshot()` throws, the sweep fails before updating the
  list, the due item stays due and the timer is re-armed at 0 ms.
- **Where:** `src/main/mcp/temporary-items.ts` (`sweepNow`, `arm`).
- **Why left:** the snapshot is read from memory and is not known to throw.
- **Suggested fix:** after a failed sweep, re-arm with the one-minute wake-up
  instead of the overdue deadline.

### A failed client flush skips the quit sweep

- **What:** if `clients.flush()` throws at quit, `temporary.quit()` never
  runs, so the phase never closes and the quit's own stops count as run ends.
- **Where:** `src/main/mcp/mcp-control.ts` (`shutdown`).
- **Why left:** it needs the clients file to be unwritable at quit.
- **Suggested fix:** flush inside a `try`, or close the temporary phase first.

### A session can be closed twice

- **What:** `closing ??=` is assigned only after the synchronous part of the
  close ran, so a transport `onclose` fired during it starts a second close.
- **Where:** `src/main/mcp/session.ts` (`close`).
- **Why left:** harmless today: the second close finds nothing left to do.
- **Suggested fix:** assign `closing` before running any of the close.

### Deleting an action does not stop its run

- **What:** `actions:delete` removes the action from the configuration but
  leaves a running one running, although the comment at the top of
  `temporary-items.ts` and the `after_time` description promise that a
  running item is stopped first.
- **Where:** `src/main/ipc/config-ipc.ts` (`actions:delete`).
- **Why left:** it predates this change; the run ends on its own.
- **Suggested fix:** cancel the action's run before deleting it, as
  `commands:delete` stops its process.

### Restarting an `after_run` command can remove it mid-restart

- **What:** `restart` stops the command, which ends a run, and then starts it.
  With no delay, an `after_run` command is due at once; when the start has to
  wait (a confirmation, a single-mode group), the sweep can remove it before
  it starts again.
- **Where:** `src/main/mcp/tools/control-tools.ts` (`restart`).
- **Why left:** it needs an `after_run` command without a delay, restarted
  with a start that waits.
- **Suggested fix:** hold run ends for the process while a restart is in
  progress.

### The history still lists removals the user undid

- **What:** `list_removed_temporary_items` lists every removal entry, also one
  the user brought back from «Actividad», so the assistant may create a
  duplicate of an item that exists.
- **Where:** `src/main/mcp/tools/temporary-tools.ts` (the `run` loop).
- **Why left:** the assistant can check `list_groups` before creating it.
- **Suggested fix:** mark or skip entries whose removal was undone.

### The history skips the group check once the backup is gone

- **What:** the check that hides items in groups the client can no longer see
  reads the backup. Backups go after 30 days while the audit can keep up to
  365, so older entries are listed whatever the group access.
- **Where:** `src/main/mcp/tools/temporary-tools.ts` (`stillVisible` is only
  called with a backup).
- **Why left:** what is listed then is a name and a date, with no definition.
- **Suggested fix:** keep the group id in the audit entry and check it there.

### The history redacts with the backup's secrets only

- **What:** a definition is redacted with the secrets known when it went, not
  with the live configuration's, so a secret added later is not hidden in it.
- **Where:** `src/main/mcp/tools/temporary-tools.ts` (`definitionOf`).
- **Why left:** a later secret is rarely in an older definition.
- **Suggested fix:** redact with the union of the backup's and the live
  configuration's secrets.

### Older history entries have no definition

- **What:** backups are pruned after 30 days while the audit can keep up to
  365, so the history answers `definition: null` for older removals.
- **Where:** `src/main/mcp/config-port-wiring.ts` (`pruneBackups`),
  `src/main/mcp/audit-log.ts` (retention).
- **Why left:** the tool says so, and the removal itself is still listed.
- **Suggested fix:** keep the backups of temporary removals as long as the
  audit keeps their entries.

### The MCP server can open after a quit

- **What:** `startIfEnabled` awaits the launch sweep before starting MCP. A
  quit that lands while that sweep runs stops nothing, and MCP starts after.
- **Where:** `src/main/mcp/mcp-control.ts` (`startIfEnabled`, `shutdown`).
- **Why left:** it needs a quit within the launch sweep, and the process exits
  right after anyway.
- **Suggested fix:** check the phase after the sweep, before starting.

### A `session_ends` item approved after its session closed

- **What:** a temporary create still awaiting the user's confirmation when its
  session closes is added under a session that was already swept. It goes
  only at the quit, or at the next start.
- **Where:** `src/main/mcp/session.ts` (`close`),
  `src/main/mcp/temporary-items.ts` (`add`).
- **Why left:** it needs the user to approve a create after the assistant
  disconnected.
- **Suggested fix:** cancel the session's pending asks on close, or sweep an
  item added for a session that already ended.

### A pre-script can go while a workflow whose removal failed still uses it

- **What:** a sweep decides whether a pre-script is still used from the
  workflows that are not being removed in it. If a workflow's removal fails in
  that sweep, the workflow stays but the pre-script it runs is removed anyway.
- **Where:** `src/main/mcp/temporary-items.ts` (`sweepNow`, `used`).
- **Why left:** it needs the workflow's removal to fail while the pre-script's
  succeeds in the same sweep; both go through the same backup and config write,
  so they fail together, and the removal is backed up and can be undone.
- **Suggested fix:** after the workflow removals, check the pre-scripts against
  a fresh snapshot instead of the workflows planned to stay.

### The history query only searches the newest 500 removals

- **What:** `list_removed_temporary_items` filters by `query` after taking the
  client's 500 newest removals, so an older match within the retention is not
  found.
- **Where:** `src/main/mcp/session-calls.ts` (`removedTemporaries`),
  `src/main/mcp/tools/temporary-tools.ts`.
- **Why left:** it needs more than 500 removals by one client within the
  retention.
- **Suggested fix:** pass the query to the audit lookup, or page until the
  limit is reached.

### Opening another report clears an edited draft

- **What:** while the report dialog holds edited text, opening another report
  from the tray strip or a notice resets both fields without asking.
- **Where:** `renderer/report-modal.ts` (`loadPreview`, reached from
  `openReportModal`).
- **Why left:** it needs a second report opened while the first one is being
  edited; only the user's edits are lost, the report itself is still pending.
- **Suggested fix:** when `edited(dlg)`, ask before replacing the report, and
  open the new one directly when nothing was edited.

### A report click right after a dismissal is ignored

- **What:** the strip's double-click guard is shared by both buttons, so a
  click on «Reportar…» within 400 ms of dismissing the previous report is
  ignored.
- **Where:** `renderer/tray/report-strip.ts` (`guarded`).
- **Why left:** that guard is what keeps the second half of a double click
  from landing on the report the first click uncovered; a deliberate click
  that fast is rare and a second try works.
- **Suggested fix:** remember which action the last click was, and only
  swallow a repeat of the same one.

### An indented fence marker closes a code block in the preview

- **What:** inside a fenced block, a line such as four spaces followed by
  three backticks closes the fence, so what follows is rendered as Markdown
  instead of code. CommonMark allows at most three leading spaces on a
  closing fence.
- **Where:** `renderer/md-mini.ts` (the `fence` branch uses `line.trim()`).
- **Why left:** preview only; GitHub renders the published issue correctly.
- **Suggested fix:** refuse a closing marker with more than three leading
  spaces before trimming it.

### An uncertain gh result keeps the next report's button locked

- **What:** when publishing report A with gh ends uncertain (`ghUncertain`),
  `createdMaybe` stays set, so opening report B leaves its «Publicar en
  GitHub» button disabled.
- **Where:** `renderer/report-modal.ts` (`loadPreview`, `createdMaybe`).
- **Why left:** it needs an uncertain gh outcome followed by another report in
  the same window; «Abrir en GitHub» and «Copiar markdown» still work, and
  reopening the window clears it.
- **Suggested fix:** remember which report the uncertain result belongs to and
  only lock that one.

### Copying an emptied editor copies the generated report

- **What:** if the user clears the editor and presses «Copiar markdown», the
  empty body is refused by main, which copies the generated report instead,
  settles the pending report and the dialog reports success.
- **Where:** `renderer/report-modal.ts` (the `data-copy` handler),
  `src/main/ipc/report-ipc.ts` (`app:copyReport`).
- **Why left:** copying an empty report is not a real use; what is copied is
  still the right report.
- **Suggested fix:** validate the edited body with `ghBodyError` before
  sending it, and keep the generated fallback only when no body was sent.

### Wording

- **What:**
  - The tooltip's «después de ejecutarse» reads as "after it starts" for a
    command, which goes after it stops.
  - The audit summary «al cerrarse» has no subject, and also covers the
    removals at the next start. A pre-script that waited for a temporary
    workflow is summarized with its own lifetime, not with the workflow.
  - The `temporary_until` description does not say that a stop caused by
    DevBar quitting is not a run ending, nor that an `after_run` action
    cancelled at quit is never resumed.
- **Where:** `renderer/temporary-marks.ts` (`when`),
  `src/main/mcp/temporary-items.ts` (`REMOVED`),
  `src/main/mcp/tools/config-schemas.ts` (`TEMPORARY_INPUT`).
- **Why left:** copy only; the behavior is right.
- **Suggested fix:** «después de pararse» for a command, «al cerrarse DevBar»,
  a summary for a deferred removal, and a sentence in the description.
