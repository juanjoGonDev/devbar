import type { Writable } from 'node:stream';
import { parseAskArgs, type AskCommand } from './args.js';
import { ASK_EXIT, exitCodeFor, type AskReply } from './protocol.js';
import { sendAsk, type SendDeps } from './send.js';

export interface AskClientDeps extends SendDeps {
  argv: readonly string[];
  stdout: Writable;
  stderr: Writable;
  exit(code: number): void;
}

const ASK_UNAVAILABLE =
  'devbar ask: DevBar no está abierto o no se puede contactar con él.';

function print(command: AskCommand, reply: AskReply, deps: AskClientDeps) {
  if (reply.outcome === 'error') {
    deps.stderr.write(`devbar ask: ${reply.message}\n`);
    return;
  }
  if (command.json)
    deps.stdout.write(
      JSON.stringify({
        answer: reply.answer,
        outcome: reply.outcome,
        answeredBy: reply.answeredBy,
      }) + '\n',
    );
  else if (reply.answer !== null) deps.stdout.write(reply.answer + '\n');
}

export async function runAsk(deps: AskClientDeps): Promise<void> {
  const parsed = parseAskArgs(deps.argv);
  if (!parsed.ok) {
    deps.stderr.write(parsed.error + '\n');
    deps.exit(ASK_EXIT.usage);
    return;
  }
  const reply = await sendAsk(parsed.command, deps);
  if (!reply) {
    deps.stderr.write(ASK_UNAVAILABLE + '\n');
    deps.exit(ASK_EXIT.unavailable);
    return;
  }
  print(parsed.command, reply, deps);
  deps.exit(exitCodeFor(reply));
}
