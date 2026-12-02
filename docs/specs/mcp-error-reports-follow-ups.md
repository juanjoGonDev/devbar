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

### A failed removal is forgotten

- **What:** when a delete answers `ok: false` (a service that will not stop),
  the item is audited as an error and dropped from `temporary.json`. It stays
  in the configuration as a permanent item.
- **Where:** `src/main/mcp/temporary-items.ts` (end of `sweepNow`).
- **Why left:** it needs a stop that fails, and the audit records it.
- **Suggested fix:** have `remove` answer whether it succeeded, and keep the
  failed items and their skipped children for the next sweep.

### An item confirmed after its session closed waits for the next start

- **What:** a temporary create still awaiting the user's confirmation when its
  session closes is tracked under a session that was already swept. It is
  removed only at the next app start or MCP restart.
- **Where:** `src/main/mcp/session.ts` (`close`),
  `src/main/mcp/temporary-items.ts` (`add`).
- **Why left:** it needs the user to approve a create after the assistant
  disconnected.
- **Suggested fix:** cancel the session's pending asks on close, or sweep an
  item added for a session that already ended.

### Sweeps are not serialized

- **What:** two sweeps that run at the same time can delete the same item
  twice. This happens when MCP is switched off and on during a sweep, or when
  two sessions close together. The deletes are no-ops, but the audit and undo
  entries are doubled.
- **Where:** `src/main/mcp/temporary-items.ts`.
- **Why left:** no data is lost.
- **Suggested fix:** chain the sweeps through one promise.

### Resumed after a crash, then removed

- **What:** after a crash, a running temporary service is resumed at startup
  and then swept a moment later, when MCP starts.
- **Where:** `src/main.ts` (resume in `whenReady`, MCP start in
  `scheduleBootWork`).
- **Why left:** it needs a crash with a temporary service running, and the
  result is a short extra run.
- **Suggested fix:** skip ids listed in `temporary.json` when resuming, or
  sweep first.

### `temporary.json` is not written atomically

- **What:** a crash in the middle of a write leaves a truncated file. It parses
  as empty, so the leftovers are never removed.
- **Where:** `src/main/mcp/local-endpoint.ts` (`save`).
- **Why left:** it needs a crash during a write of a small file.
- **Suggested fix:** write to a temp file and rename it, as
  `src/error-journal.ts` does.

### An audit write that fails ends the sweep pass

- **What:** `remove` records the audit entry outside its `try`. If that write
  throws, the remaining items of the pass are not attempted, and the deleted
  item's undo token is not recorded. The outer catch logs it, and a later
  sweep retries the rest.
- **Where:** `src/main/mcp/temporary-items.ts` (`remove`, `sweepNow`).
- **Why left:** it needs the audit file to become unwritable during a sweep.
- **Suggested fix:** catch around each item, so one failure does not end the
  pass.

### A workflow saved during a sweep can lose a pre-script step

- **What:** the sweep decides from one snapshot whether a temporary pre-script
  is still used. If a permanent workflow that uses it is saved while earlier
  removals are awaited, deleting the pre-script prunes that step silently.
- **Where:** `src/main/mcp/temporary-items.ts` (`sweepNow`, `used`).
- **Why left:** it needs a save to land during a sweep's awaits, and the step
  can be added back by editing the workflow.
- **Suggested fix:** re-read the workflows right before each pre-script
  deletion.

### Another session's temporary workflow keeps a pre-script

- **What:** a temporary pre-script used only by another session's temporary
  workflow counts as used, so it is kept and stops being tracked.
- **Where:** `src/main/mcp/temporary-items.ts` (`staying`).
- **Why left:** it needs two sessions sharing temporary items.
- **Suggested fix:** leave every listed temporary workflow out of `staying`,
  whatever its session.

### `undo_last_change` can undo DevBar's cleanup

- **What:** a sweep's deletions are audited under the creating client, with an
  undo token. That client's next `undo_last_change` can restore a swept item
  as permanent instead of undoing its own last change.
- **Where:** `src/main/mcp/temporary-items.ts` (`remove`),
  `src/main/mcp/audit-log.ts` (`latestUndoable`).
- **Why left:** it needs an undo right after a sweep, and the user can see and
  revert it in the audit.
- **Suggested fix:** keep sweep entries out of `latestUndoable`, for example
  with a flag.
