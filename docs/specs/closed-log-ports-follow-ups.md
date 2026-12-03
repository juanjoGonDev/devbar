# Closed log ports follow-ups

The self-review of the change that hides log-announced ports once they close
(branch `fix/drop-closed-log-ports`, issue #151) found the item below. It is
not severe, so it was left out of the change on purpose. The entry says what
it is, where it lives, why it was left out, and how to fix it.

## Minor follow-ups

### A hidden LAN port can keep reaching another device after a network change

- **What:** a command that announced `http://192.168.1.20:8080/` keeps that
  literal host. If the machine moves to another network where that address
  is a different device, and that device refuses the port, the port stays
  hidden and DevBar asks the other device again on every scan, about every
  5 s, for as long as the command runs. It sends no data.
- **Where:** `src/ports/port-detection.ts`, `checkUnbound`. The local host
  names are captured once per run, in `onState` (`names = deps.hostNames()`).
- **Why left:** it needs a network change in the middle of a run, a LAN URL
  in the log, and a foreign device that actively refuses that port. The
  one-time HTTP probe already used the stale names before this change.
- **Suggested fix:** refresh `deps.hostNames()` in `checkUnbound`, and stop
  asking a port whose host is no longer loopback or one of this machine's
  names.

### A port announced with the machine's host name is never hidden

- **What:** a tool that prints `http://<host name>:PORT/` gets that URL
  checked as is, and the check cannot tell, so a closed port stays listed:
  - On macOS the `.local` name also resolves to an IPv6 link-local address
    with no scope, which answers `EHOSTUNREACH` rather than `ECONNREFUSED`.
  - On Windows the computer name resolves to every adapter's addresses, often
    four or more with WSL or Hyper-V. At about 2 s per refusal, they outlast
    the check's 7 s timeout, and each check holds a socket that long.
- **Where:** `src/ports/http-probe.ts`, `refused()` and
  `OPEN_CHECK_TIMEOUT_MS`.
- **Why left:** host-name URLs are rare in dev-server logs, and it is no worse
  than before the change.
- **Suggested fix:** check the port on loopback when the host is this
  machine's own name. That covers both systems; counting `EHOSTUNREACH` and
  `ENETUNREACH` as refusals covers only macOS.

### Hidden ports are asked again on every scan

- **What:** a hidden port is checked every ~5 s while the command runs. A
  watch tool that announces a new random port on every rerun leaves more and
  more of them; on Windows each refused `localhost` check holds a socket for
  about 4 s.
- **Where:** `src/ports/port-detection.ts`, `checkUnbound`.
- **Why left:** the checks go to loopback and leave nothing in any log; the
  count only grows with the ports a single run announces.
- **Suggested fix:** skip the check for a hidden port some scan saw bound,
  since a scan finds it again when it reopens, and back off the checks of
  the others.

### A hidden port announced again waits for the next scan

- **What:** when a hidden port's server prints its URL again, `onLog` skips
  it because the port is already announced. It shows again at the next
  scan, which the hide already brought forward to about a second.
- **Where:** `src/ports/port-detection.ts`, `onLog`.
- **Why left:** the nudge on hide covers the usual reload.
- **Suggested fix:** in `onLog`, clear `closed` for a port announced again,
  then publish and nudge as for a new port.

### A hidden port another process takes over shows again under the old command

- **What:** a port some scan saw, hidden after it closed, is asked again on
  every scan. If another command then binds it, the check connects to that
  server, so the old command lists the port again, pointing at the other
  service, and keeps asking it every ~5 s.
- **Where:** `src/ports/port-detection.ts`, `checkUnbound`.
- **Why left:** it needs a port reused while the first command keeps running;
  before the change the port stayed listed under the old command anyway.
- **Suggested fix:** skip the check for a hidden port some scan saw bound
  (`run.seen.has(port) && run.closed.has(port)`): a scan finds it again when
  its own process tree reopens it. This also covers "Hidden ports are asked
  again on every scan" for those ports.

### An old refusal can hide a port a newer scan already saw

- **What:** a check started while a reloading port refused can resolve after
  a later scan saw the port bound and a third scan missed it again. The
  answer only compares against the latest scan, so the open port is hidden.
- **Where:** `src/ports/port-detection.ts`, the answer handler in
  `checkUnbound`.
- **Why left:** it needs a check slower than two scans (Windows `localhost`
  refusals, nudged scans) and fixes itself: the hide nudges a scan that finds
  the port about a second later.
- **Suggested fix:** keep a token per check in `checking` and drop it in
  `onScan` for every bound port, so an answer whose token was dropped is
  ignored.

### A reloading server's port blinks out of the selector

- **What:** one refusal hides a port at once. When a scan lands while
  nodemon or `node --watch` restarts, the port disappears until the nudged
  scan about a second later, and longer for a slow restart. The logs window
  closes an open «Elegir puerto» menu when the ports change.
- **Where:** `src/ports/port-detection.ts`, the answer handler in
  `checkUnbound`.
- **Why left:** the nudge on hide keeps it to about a second.
- **Suggested fix:** hide only after two refusals in a row, the second from
  the check after the nudged scan.

### A check of a LAN URL can still count as a TLS server's error

- **What:** the command is muted after a check that connected, but
  `isProbeNoise` matches a TLS handshake error only from `127.0.0.1` or
  `[::1]`. A check of an announced LAN URL (`https://192.168.1.20:8443/`)
  arrives from the LAN address, so a Go TLS server's `TLS handshake error`
  line for it still counts as an error, once per check that connects.
- **Where:** `src/ports/http-probe.ts`, `isProbeNoise`.
- **Why left:** it needs a TLS server announced only by its LAN address
  whose port the scans miss. The narrow match keeps real handshake errors
  from LAN clients counted.
- **Suggested fix:** check a LAN URL on loopback when its address is one of
  this machine's own, so the line always comes from loopback.

### An open check while scans keep failing mutes the command's real 404s

- **What:** each check that connects mutes the command for 3 s with the
  whole `isProbeNoise` matcher, `404` and `GET /` included, though a bare
  connect sends no request. A port some scan saw is checked whenever scans
  miss it, so while the scans keep failing (a Windows scan that times out
  returns empty lists) its open checks mute about 3 s of every scan cycle,
  and a real `… status code 404` error line goes uncounted.
- **Where:** `src/main/port-wiring.ts` (the `checkPort` wrapper),
  `src/ports/port-detection.ts` (`checkUnbound`).
- **Why left:** it needs scans that keep failing while the port stays open;
  a scan that works stops the checks.
- **Suggested fix:** mute after an open check only when the URL is
  `https:`, since only a TLS server logs a bare connect. A matcher for the
  TLS line alone needs `ProbeNoise` to keep one window per matcher, so it
  does not replace a running probe's window.

### A port another process takes over while it is still listed is checked forever

- **What:** a port some scan saw is never treated as outside the process
  tree. If its server exits and another command binds the port before the
  next scan, every check connects to the new server, so the first command
  keeps listing the port and checks it about every 5 s for the rest of its
  run. A TLS server logs each check as an error under the other command,
  which the mute does not cover since it goes to the first command.
- **Where:** `src/ports/port-detection.ts`, `checkUnbound`;
  `src/main/port-wiring.ts`, the mute after an open check.
- **Why left:** it needs another command to take the port over between two
  scans while the first keeps running. Unlike "A hidden port another
  process takes over…", this port is never hidden.
- **Suggested fix:** count open answers in a row for seen ports too, and
  after `OUTSIDE_TREE_CHECKS` of them while scans keep missing it, hide the
  port and stop asking; a scan of the command's own tree shows it again.
