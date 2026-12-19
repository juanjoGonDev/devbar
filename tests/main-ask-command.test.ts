import { describe, expect, it } from 'vitest';
import { createAskCommand, pathHas } from '../src/main/ask/ask-command.js';

function posix(
  files: Record<string, string> = {},
  loginPath = '/usr/bin:/home/ana/.local/bin',
) {
  const written: Record<string, { content: string; mode: number }> = {};
  const dirs: string[] = [];
  const command = createAskCommand({
    platform: 'linux',
    userHome: '/home/ana',
    binDir: '/home/ana/.config/DevBar/ask/bin',
    loginPath: () => loginPath,
    readFile: (file) => files[file] ?? written[file]?.content ?? null,
    writeFile: (file, content, mode) => {
      written[file] = { content, mode };
    },
    removeFile: (file) => {
      delete written[file];
      delete files[file];
    },
    mkdir: (dir) => dirs.push(dir),
    powershell: () => Promise.reject(new Error('no PowerShell here')),
  });
  return { command, written, dirs };
}

describe('src/main/ask/ask-command.ts', () => {
  it('installs a shim in ~/.local/bin that runs DevBar’s own', async () => {
    const { command, written, dirs } = posix();
    expect(await command.status()).toEqual({
      installed: false,
      location: '/home/ana/.local/bin/devbar',
      inPath: true,
    });
    const result = await command.install();
    expect(result).toEqual({
      ok: true,
      state: {
        installed: true,
        location: '/home/ana/.local/bin/devbar',
        inPath: true,
      },
    });
    expect(dirs).toEqual(['/home/ana/.local/bin']);
    expect(written['/home/ana/.local/bin/devbar']).toEqual({
      content:
        '#!/bin/sh\n# devbar-ask-shim\nexec \'/home/ana/.config/DevBar/ask/bin/devbar\' "$@"\n',
      mode: 0o755,
    });
    expect(await command.uninstall()).toMatchObject({
      ok: true,
      state: { installed: false },
    });
  });

  it('says when ~/.local/bin is not in the PATH', async () => {
    const { command } = posix({}, '/usr/bin');
    expect(await command.install()).toMatchObject({
      ok: true,
      state: { installed: true, inPath: false },
    });
  });

  it('never replaces or removes another program called devbar', async () => {
    const files = { '/home/ana/.local/bin/devbar': '#!/bin/sh\necho other\n' };
    const { command } = posix(files);
    expect(await command.install()).toEqual({
      ok: false,
      error:
        'Ya hay otro programa en /home/ana/.local/bin/devbar; no lo sustituyo.',
    });
    expect(await command.uninstall()).toMatchObject({ ok: true });
    expect(files['/home/ana/.local/bin/devbar']).toBe(
      '#!/bin/sh\necho other\n',
    );
  });

  it('adds DevBar’s folder to the user PATH on Windows, passing it out of the script', async () => {
    let userPath = '%USERPROFILE%\\bin';
    const calls: { script: string; env: Record<string, string> }[] = [];
    const command = createAskCommand({
      platform: 'win32',
      userHome: 'C:\\Users\\ana',
      binDir: "C:\\Users\\an'a$(Remove-Item x)\\bin",
      loginPath: () => '',
      readFile: () => null,
      writeFile: () => undefined,
      removeFile: () => undefined,
      mkdir: () => undefined,
      powershell: (script, env) => {
        calls.push({ script, env });
        if (env.DEVBAR_ASK_ADD === '1')
          userPath = `${userPath};${env.DEVBAR_ASK_BIN ?? ''}`;
        if (env.DEVBAR_ASK_ADD === '0') userPath = '%USERPROFILE%\\bin';
        return Promise.resolve(userPath);
      },
    });
    expect(await command.status()).toMatchObject({ installed: false });
    expect(await command.install()).toMatchObject({
      ok: true,
      state: { installed: true, inPath: true },
    });
    const write = calls.find((call) => call.env.DEVBAR_ASK_ADD === '1');
    expect(write?.script).not.toContain('Remove-Item x');
    expect(write?.script).toContain('ExpandString');
    expect(await command.uninstall()).toMatchObject({
      ok: true,
      state: { installed: false },
    });
  });

  it('reports a PowerShell failure', async () => {
    const command = createAskCommand({
      platform: 'win32',
      userHome: 'C:\\Users\\ana',
      binDir: 'C:\\bin',
      loginPath: () => '',
      readFile: () => null,
      writeFile: () => undefined,
      removeFile: () => undefined,
      mkdir: () => undefined,
      powershell: () => Promise.reject(new Error('denied')),
    });
    expect(await command.install()).toEqual({
      ok: false,
      error: 'No se pudo cambiar el PATH: denied',
    });
  });

  it('matches PATH entries the way each system does', () => {
    expect(pathHas('win32', 'C:\\A\;c:\\bin', 'C:\\BIN')).toBe(true);
    expect(pathHas('linux', '/a:/Bin', '/bin')).toBe(false);
    expect(pathHas('linux', '/a:/bin/', '/bin')).toBe(true);
  });
});
