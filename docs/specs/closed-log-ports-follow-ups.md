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

### A port announced with the macOS host name is never hidden

- **What:** a tool that prints `http://<host name>:PORT/` gets that URL
  checked as is. On macOS the `.local` name also resolves to an IPv6
  link-local address with no scope, which answers `EHOSTUNREACH` rather than
  `ECONNREFUSED`, so a closed port reads as open and stays listed.
- **Where:** `src/ports/http-probe.ts`, `refused()`.
- **Why left:** host-name URLs are rare in dev-server logs, and it is no worse
  than before the change.
- **Suggested fix:** count `EHOSTUNREACH` and `ENETUNREACH` as refusals too,
  or check the port on loopback when the host is this machine's own name.

### A check that fails for another reason counts as open

- **What:** `isPortOpen` reads a timeout, an unknown host or a mixed
  `AggregateError` as open. A hidden port then shows again until its next
  check, and a port no scan saw stops being asked after two such answers in
  a row. The tests only cover the "keep" answer for a bad URL.
- **Where:** `src/ports/http-probe.ts` (`isPortOpen`),
  `src/ports/port-detection.ts` (`checkUnbound`).
- **Why left:** it needs a transient network error on a loopback or LAN
  port, and the next refusal hides the port again.
- **Suggested fix:** return open, closed or unknown, and leave the state
  untouched on unknown. Add a test that drives a non-refusal error.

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

### The check can show up as an error in a TLS server's log

- **What:** Go's `net/http` logs `http: TLS handshake error … EOF` for a
  connection that closes before the handshake, and that line matches the
  default error pattern, so it can turn the group red. A port outside the
  process tree is checked twice; a port some scan saw is checked whenever
  scans miss it.
- **Where:** `src/ports/http-probe.ts` (`isPortOpen`),
  `src/main/port-wiring.ts` (the check is not muted like the HTTP probe).
- **Why left:** it needs a TLS server whose URL is in the log and whose port
  the scans miss.
- **Suggested fix:** pass the process id to `isOpen` and mute it in
  port-wiring like `classifier.kind`, and add `/\bTLS handshake error\b/` to
  `isProbeNoise`.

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
