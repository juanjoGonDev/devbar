# Log search dock follow-ups

The self-review of the change that docks «Buscar en el log» under the toolbar
(branch `feat/dock-log-search-bar`) found the items below. None of them is
severe, so they were left out of the change on purpose. Each entry says what
it is, where it lives, why it was left out, and how to fix it.

## Minor follow-ups

### The tick lane appears a moment after the log makes room for it

- **What:** when the bar opens, `main` reserves the tick lane's 12px at once,
  but the lane itself shows up to 150 ms later. Until then the log's right
  edge shows a blank strip.
- **Where:** `renderer/logs/find.ts`. `findTicksEl.hidden` is only cleared in
  `paintTicks`, which runs through `scheduleTicks` (`TICKS_DELAY_MS`).
- **Why left:** cosmetic. The lane's colour is close to the log's background,
  so the gap barely shows.
- **Suggested fix:** set `findTicksEl.hidden = !next` in `setOpen`.

### The silence popover sits lower while the bar is open

- **What:** the silence popover is `position: absolute; top: 8px` inside
  `.log-container`, so while the find bar is open it sits below its toolbar
  toggle by the bar's height: about 43px with the bar on one row, 77px with
  two, and 107px with three on the narrowest panes. It also loses that much
  of its maximum height.
- **Where:** `renderer/logs.css` (`.silence-popover`), `renderer/logs.html`
  (`#silence-popover` inside `.log-container`).
- **Why left:** anchoring it to the toggle means moving it out of
  `.log-container`, whose `overflow: hidden` would otherwise clip it, and
  re-checking every place that positions it.
- **Suggested fix:** move the popover out of `.log-container` and place it
  under its toggle in the header, sizing its maximum height from the window.

### Find options overwrite each other across log windows (pre-existing)

- **What:** each logs window reads `devbar.logs.find` once at startup and
  writes the whole object on every toggle flip. With two windows open, a flip
  in one overwrites the toggles the other saved, and neither window shows the
  other's change until it is reopened.
- **Where:** `renderer/logs/find.ts` (`loadOptions`, `saveOptions`,
  `flipOption`).
- **Why left:** it predates this change, and the worst outcome is a toggle
  that comes back in its previous state.
- **Suggested fix:** listen to the `storage` event for `devbar.logs.find`;
  reload the options, repaint the toggles and re-apply the query.

### Closing the bar leaves its timers pending (pre-existing)

- **What:** `closeFind` does not clear a pending query or ticks timer, so an
  Escape pressed mid-debounce is followed by one extra repaint of the rows
  and the (hidden) lane.
- **Where:** `renderer/logs/find.ts` (`closeFind`, `queryTimer`,
  `ticksTimer`).
- **Why left:** it predates this change and is harmless: the extra repaint
  draws the same rows with no find marks.
- **Suggested fix:** clear both timers in `closeFind`, as `applyQuery`
  already does for the query timer.

## Second review round

A second round of independent reviewers found the items below. They were
accepted as minor and left out of the change for the same reason.

### The macOS shortcuts follow the physical key, not the labelled one

- **What:** on macOS, ⌥⌘C, ⌥⌘W and ⌥⌘R match `event.code`, the physical
  key. On AZERTY or Dvorak the keys labelled W, C or R are other physical
  keys, so the tooltip names one key and another one flips the toggle.
- **Where:** `renderer/logs/find.ts` (`shortcutOption`, and the tooltips built
  from `SHORTCUTS`).
- **Why left:** Option changes `event.key` on macOS, so the physical key is
  the only reliable signal there, and QWERTY boards are unaffected.
- **Suggested fix:** resolve the labelled letter through
  `navigator.keyboard.getLayoutMap()` when it is available, and match the
  `event.code` that layout puts the letter on.

### Alt+C, Alt+W and Alt+R never fire on Cyrillic or Greek layouts

- **What:** off macOS the shortcuts match `event.key`. On a Cyrillic or Greek
  layout that is a non-Latin letter («с», «ц», «к», or «ψ», «ς», «ρ»), so
  none of the three chords ever matches.
- **Where:** `renderer/logs/find.ts` (`shortcutOption`).
- **Why left:** the buttons still work, and Latin layouts, AZERTY and Dvorak
  included, are unaffected.
- **Suggested fix:** when `event.key` is not an ASCII letter, fall back to
  `event.code` (`KeyC`, `KeyW`, `KeyR`).

### An IME composition with Alt held could flip a toggle

- **What:** the shortcut handler does not check `event.isComposing`, so a
  keystroke that is part of an IME composition, with Alt held, can flip a
  toggle instead of reaching the composition. The Enter handler already
  checks it.
- **Where:** `renderer/logs/find.ts` (the `keydown` listener on `findEl`).
- **Why left:** it needs an IME that composes with Alt held, which is rare.
- **Suggested fix:** return early from the shortcut branch when
  `event.isComposing` is true.

### The last lines stay hidden when the dock grows while following an idle log

- **What:** while following the tail of a log that is not printing, the
  dock's height can change while the bar is open, for example when the count
  grows wide enough to wrap `.find-moves` onto another row. `main` gets
  shorter without a scroll event, so the last lines sit below the fold until
  the next line arrives or the reader scrolls.
- **Where:** `renderer/log-view/pane.ts` (following the tail), and
  `renderer/logs.css` (`.find-moves` wrapping in the narrow
  `@container find-dock` layout).
- **Why left:** it only happens while the log is idle, and the next line or
  any scroll puts the tail back.
- **Suggested fix:** a `ResizeObserver` on `main` that pins the tail again
  (`scrollTop = scrollHeight`) while following.

### A filter applied after a scroll pause resumes live following (context only)

- **What:** when `applyFilter` has no line to stand on, it falls back to
  `renderAtBottom`, which reaches the tail and resumes live following even if
  the reader had paused it by scrolling.
- **Where:** `renderer/log-view/pane.ts` (`applyFilter`, `renderAtBottom`,
  `updateScrollButton`).
- **Why left:** `main` behaves the same way, so this change does not alter
  it. It is noted only for context.
- **Suggested fix:** none planned. If it is ever wanted, keep the pause when
  the fallback lands at the tail after a pause by scrolling.

## Third review round

The third round found nothing severe. These are the minor items it left.

### Folded stack rows confuse the top-line search

- **What:** `topEntryInView` binary-searches the drawn rows by
  `offsetTop + offsetHeight`. Rows inside a folded stack are hidden
  (`display: none`) and read 0 for both, which breaks the ordering the search
  relies on. With a folded block at a probe point it can return a row far
  below the screen. The reading place then drifts by however much the rows in
  between rewrapped, and the first hit is counted from that row too.
- **Where:** `renderer/logs/reading-place.ts` (`topEntryInView`).
- **Why left:** it needs a folded stack at a probe point while the bar opens
  or closes, and the result is a small scroll drift. The search itself
  predates this change.
- **Suggested fix:** skip `.folded` rows (or rows with `offsetParent === null`)
  while probing.

### Closing near the tail resumes live following

- **What:** paused by scrolling to within the dock's height (2 to 5 lines) of
  the tail, closing the bar grows `main`, the view clamps to the tail, and
  `updateScrollButton` dispatches `reachedTail`, so live following resumes. On
  main the floating bar never moved the view.
- **Where:** `renderer/logs/find.ts` (`closeFind`),
  `renderer/log-view/pane.ts` (`repaintInPlace`, `updateScrollButton`).
- **Why left:** it only happens a few lines from the tail, where following
  again is a reasonable outcome.
- **Suggested fix:** in `closeFind`, when the reader was paused by scrolling,
  keep the pause even if the view lands at the tail.

### The following-tail early return has no test of its own

- **What:** `readingPlace` returns `null` while following, but the test that
  covers following still passes without that line, because `repaintInPlace`
  pins the tail again afterwards.
- **Where:** `renderer/logs/reading-place.ts` (`readingPlace`),
  `tests/logs-find.test.ts`.
- **Why left:** the behaviour is right either way; only the proof is missing.
- **Suggested fix:** a test that checks `keepReadingPlace` leaves `scrollTop`
  alone while following, before any repaint.

### Screen readers hear the shortcut twice

- **What:** the tooltip module copies each toggle's `title`, which now ends in
  the shortcut, into `aria-label`, and `aria-keyshortcuts` announces it again.
- **Where:** `renderer/tooltip.ts`, `renderer/logs/find.ts` (the toggles'
  titles).
- **Why left:** it is redundant rather than wrong.
- **Suggested fix:** set an `aria-label` without the shortcut on the three
  toggles, so the tooltip module keeps it.
