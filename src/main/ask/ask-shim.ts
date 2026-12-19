export interface ShimFile {
  name: string;
  content: string;
}

const posixQuote = (value: string): string =>
  `'${value.replaceAll("'", `'\\''`)}'`;
const windowsQuote = (value: string): string =>
  `"${value.replaceAll('"', '').replaceAll('%', '%%')}"`;

export function shimFiles(
  platform: NodeJS.Platform,
  execPath: string,
  cliPath: string,
): ShimFile[] {
  if (platform === 'win32')
    return [
      {
        name: 'devbar.cmd',
        content: [
          '@echo off',
          'setlocal',
          'set ELECTRON_RUN_AS_NODE=1',
          `${windowsQuote(execPath)} ${windowsQuote(cliPath)} %*`,
          '',
        ].join('\r\n'),
      },
    ];
  return [
    {
      name: 'devbar',
      content: [
        '#!/bin/sh',
        `ELECTRON_RUN_AS_NODE=1 exec ${posixQuote(execPath)} ${posixQuote(cliPath)} "$@"`,
        '',
      ].join('\n'),
    },
  ];
}
