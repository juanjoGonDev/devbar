import fs from 'node:fs';
import os from 'node:os';
import { connectSocket } from '../mcp/bridge.js';
import { runAsk } from './client.js';

void runAsk({
  argv: process.argv.slice(2),
  env: process.env,
  platform: process.platform,
  userHome: os.homedir(),
  pid: process.ppid,
  cwd: process.cwd(),
  stdout: process.stdout,
  stderr: process.stderr,
  readFile: (file) => fs.readFileSync(file, 'utf8'),
  connect: connectSocket,
  exit: (code) => {
    process.exitCode = code;
  },
});
