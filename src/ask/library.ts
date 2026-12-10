import fs from 'node:fs';
import os from 'node:os';
import { connectSocket } from '../mcp/bridge.js';
import { validateQuestion, type AskQuestion } from './args.js';
import type { AskReply } from './protocol.js';
import { sendAsk, type SendDeps } from './send.js';

export type { AskQuestion } from './args.js';

export type AskResult = AskReply | { outcome: 'unavailable' };

export class AskUsageError extends Error {}

export async function askDevBar(
  question: AskQuestion,
  deps: Partial<SendDeps> = {},
): Promise<AskResult> {
  const error = validateQuestion(question);
  if (error) throw new AskUsageError(error);
  const reply = await sendAsk(question, {
    env: process.env,
    platform: process.platform,
    userHome: os.homedir(),
    pid: process.pid,
    cwd: process.cwd(),
    readFile: (file) => fs.readFileSync(file, 'utf8'),
    connect: connectSocket,
    ...deps,
  });
  return reply ?? { outcome: 'unavailable' };
}
