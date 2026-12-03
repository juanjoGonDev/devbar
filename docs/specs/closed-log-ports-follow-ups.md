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
