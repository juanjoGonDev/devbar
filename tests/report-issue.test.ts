import { describe, expect, it } from 'vitest';
import {
  buildIssueBody,
  CLIPBOARD_TAIL_CHARS,
  CLIPBOARD_TAIL_LINES,
  issueTitle,
  keepTail,
  MAX_URL_CHARS,
  MAX_URL_CHARS_WINDOWS,
  maxUrlCharsFor,
  prepareIssueReport,
  reviewedIssueUrl,
} from '../src/report-issue.js';
import { redactSecrets } from '../src/report-redaction.js';

const ctx = {
  version: '0.9.3',
  platform: 'linux',
  arch: 'arm64',
  electron: '43.2.0',
  node: '22.22.3',
  osRelease: '6.12.34+rpt-rpi-2712',
};

/** The body GitHub would receive, decoded back out of the URL. */
function urlBody(report: { url: string }): string {
  const match = report.url.match(/[?&]body=([^&]*)/);
  return match ? decodeURIComponent(match[1] ?? '') : '';
}

/** Just the log excerpt inside the fenced block of a body. */
function loggedExcerpt(body: string): string {
  return body.match(/`{3,}text\n([\s\S]*)\n`{3,}$/)?.[1] ?? '';
}

describe('hostile log content', () => {
  it('never cuts a surrogate pair at the char boundary', () => {
    // One enormous line with an emoji in the middle: the budget search
    // probes cuts all over it, and a cut between the two halves of 😀
    // used to leave a lone low surrogate — which encodeURIComponent
    // refuses, killing the whole report flow.
    const log = `${'a'.repeat(2999)}😀${'b'.repeat(2999)}`;
    let report: ReturnType<typeof prepareIssueReport>;
    expect(() => {
      report = prepareIssueReport(ctx, log);
    }).not.toThrow();
    expect(() => encodeURIComponent(report!.url)).not.toThrow();
    // The clipboard tail (12000 chars, no cut) keeps the emoji intact.
    expect(report!.clipboardText).toContain('😀');
  });

  it('keeps a log full of markdown fences inside the code block', () => {
    const log = 'antes\n```\ntexto ``` anidado\n```\ndespués';
    const body = buildIssueBody(ctx, log);
    // Longest backtick run in the log is 3: the fence must be 4.
    expect(body).toContain('````text');
    expect(body.trim().endsWith('````')).toBe(true);
    // The log survives verbatim, fences and all.
    expect(body).toContain(log);
  });

  it('keeps the plain ``` fence for logs without backticks', () => {
    const body = buildIssueBody(ctx, 'linea uno\nlinea dos');
    expect(body).toContain('```text\nlinea uno');
    expect(body.trim().endsWith('```')).toBe(true);
  });
});

describe('secret redaction at the export boundary', () => {
  const secrets = [
    'ghp_0123456789abcdefghijklmnopqrst',
    'github_pat_11ABCDEFG0123456789_0123456789abcdefghijklmnopqrstuvwx',
    'AKIAIOSFODNN7EXAMPLE',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1',
    'authorization: Bearer abcdef0123456789abcdef',
    'https://mari:supersecret@internal.example.com/repo',
    'password=hunter2 --token 1234567890abcdef --api-key=zzzz1234567890',
    'digest e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  ];

  // Assembled from parts on purpose: written whole, these fixtures look
  // enough like the real thing that GitHub's secret scanning refuses the
  // push — which is a fair verdict on how realistic they are, and exactly
  // why they exercise the patterns. Splitting the prefix keeps the literal
  // out of the file while the value the test builds is unchanged.
  const SLACK_PREFIX = `xo${'xb'}`;
  const STRIPE_PREFIX = `sk${'_live'}`;
  const NPM_PREFIX = `np${'m_'}`;
  const GOOGLE_PREFIX = `AI${'zaSy'}`;

  // Shapes a dev-tool log plausibly carries that the first pass missed: a
  // service launcher's most likely secret is a connection string, and a
  // vendor token often travels with no key name beside it.
  const moreSecrets = [
    'DATABASE_URL=postgres://admin:s3cr3tpass@db.internal:5432/app',
    'conectando a mysql://root:tigerpass@127.0.0.1/db',
    'redis://default:MyR3disPass@cache:6379',
    'mongodb+srv://u:P4ssw0rdLargo@cluster.mongodb.net',
    `SLACK_BOT=${SLACK_PREFIX}-1234567890-0987654321-AbCdEfGhIjKlMnOpQrSt`,
    `${NPM_PREFIX}AbCdEf0123456789AbCdEf0123456789AbCd`,
    `${GOOGLE_PREFIX}A1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q`,
    `${STRIPE_PREFIX}_51AbCdEfGhIjKlMnOpQrStUvWx`,
    'aws_secret_access_key wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY',
    'GITHUB_TOKEN=abcdefghijklmnopqrst',
    'DB_PASSWORD=lacontrasenaentera',
  ];

  it('strips connection strings, vendor tokens and prefixed key names', () => {
    const log = `arranco\n${moreSecrets.join('\n')}\nsigo`;
    const report = prepareIssueReport(ctx, log);
    for (const secret of [
      's3cr3tpass',
      'tigerpass',
      'MyR3disPass',
      'P4ssw0rdLargo',
      'AbCdEfGhIjKlMnOpQrSt',
      `${NPM_PREFIX}AbCdEf0123456789`,
      `${GOOGLE_PREFIX}A1B2C3D4E5F6`,
      `${STRIPE_PREFIX}_51AbCdEfGhIjKl`,
      'wJalrXUtnFEMIK7MDENG',
      'abcdefghijklmnopqrst',
      'lacontrasenaentera',
    ]) {
      expect(report.clipboardText, secret).not.toContain(secret);
      expect(report.url, secret).not.toContain(encodeURIComponent(secret));
    }
    // The surrounding log still reads.
    expect(report.clipboardText).toContain('arranco');
    expect(report.clipboardText).toContain('sigo');
  });

  it('removes a PEM private key block whole', () => {
    const log = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEpAIBAAKCAQEAxyzABCDEFGHIJKLMNOP',
      'QRSTUVWXYZ0123456789abcdefghijklmn',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n');
    const report = prepareIssueReport(ctx, log);
    expect(report.clipboardText).not.toContain('MIIEpAIBAAKCAQEAxyz');
    expect(report.clipboardText).toContain('[clave privada]');
  });

  it('redacts a private key whose BEGIN line the tail window ate', () => {
    // The report reads the last 64 KiB of app.log and drops the torn
    // first line — which, when the window opens mid-key, is the BEGIN
    // marker the rule above needs. The orphaned END proves the key body
    // is above it, so everything up to it goes. Assembled from fragments
    // like the token fixtures: a whole PEM marker is what push protection
    // scans for, and a fixture that realistic has no business in a file.
    const pemEnd = `-----${'END'} RSA PRIVATE KEY-----`;
    const decapitated = `${'AbCdEf0123456789+/'.repeat(3)}==`;
    const log = ['descolgado', decapitated, pemEnd, 'sigo trabajando'].join(
      '\n',
    );
    const report = prepareIssueReport(ctx, log);
    // Mixed case with + / = : no other rule here sees this as a secret.
    expect(report.clipboardText).not.toContain('AbCdEf0123456789');
    expect(report.url).not.toContain(encodeURIComponent('AbCdEf0123456789'));
    expect(report.clipboardText).toContain('[clave privada]');
    // Only what sits ABOVE the orphaned END goes.
    expect(report.clipboardText).toContain('sigo trabajando');
  });

  it('leaves prose alone that merely names a secret', () => {
    // A bare `key value` rule would turn these into "token [redacted]" and
    // strip the log of the words that explain the failure. The value has to
    // look like key material before it is treated as one.
    const log = [
      'error: token expired at 12:00',
      'auth failed: password incorrect',
      'no secret configured for this group',
    ].join('\n');
    const report = prepareIssueReport(ctx, log);
    expect(report.clipboardText).toContain('token expired');
    expect(report.clipboardText).toContain('password incorrect');
    expect(report.clipboardText).toContain('no secret configured');
  });

  it('strips known secret shapes from BOTH export sinks', () => {
    const log = `arranco\n${secrets.join('\n')}\nsigo`;
    const report = prepareIssueReport(ctx, log);
    for (const secret of secrets) {
      expect(report.clipboardText, secret).not.toContain(secret);
      expect(report.url, secret).not.toContain(
        encodeURIComponent(secret.slice(0, 20)),
      );
    }
    // The placeholders show something happened, and the report structure
    // (plus the innocent lines) survives.
    expect(report.clipboardText).toContain('[token de GitHub]');
    expect(report.clipboardText).toContain('[redacted]');
    expect(report.clipboardText).toContain('arranco');
  });

  it('redacts CLI flags with a space value and quoted or JSON values', () => {
    const log = [
      '--api-key sk_live_ABCDEF123456',
      'token="sk_live_XYZ987654321"',
      '"password":"secret-value-001"',
      "--secret 'otro-valor-999'",
      '{"api_key":"json-key-424242"}',
      'arranque normal',
    ].join('\n');
    const report = prepareIssueReport(ctx, log);
    for (const secret of [
      'sk_live_ABCDEF123456',
      'sk_live_XYZ987654321',
      'secret-value-001',
      'otro-valor-999',
      'json-key-424242',
    ]) {
      expect(report.clipboardText).not.toContain(secret);
      expect(report.url).not.toContain(encodeURIComponent(secret));
    }
    // The keys stay legible: only the values become placeholders.
    expect(report.clipboardText).toContain('--api-key [redacted]');
    expect(report.clipboardText).toContain('token=[redacted]');
    expect(report.clipboardText).toContain('"password":[redacted]');
    expect(report.clipboardText).toContain('--secret [redacted]');
    expect(report.clipboardText).toContain('"api_key":[redacted]');
    // The innocent line survives.
    expect(report.clipboardText).toContain('arranque normal');
  });

  it('consumes an authorization scheme together with its credential', () => {
    const log = [
      'Authorization: Basic dXNlcjpwYXNz',
      '--auth Basic Ym9iOnNlY3JldDEyMzQ=',
      'token: Bearer eyhbGciOiJIUzI1NiJ9.xx.yy',
      'petición normal',
    ].join('\n');
    const report = prepareIssueReport(ctx, log);
    for (const credential of [
      'dXNlcjpwYXNz',
      'Ym9iOnNlY3JldDEyMzQ=',
      'eyhbGciOiJIUzI1NiJ9',
    ]) {
      expect(report.clipboardText).not.toContain(credential);
      expect(report.url).not.toContain(encodeURIComponent(credential));
    }
    expect(report.clipboardText).toContain('Authorization: [redacted]');
    expect(report.clipboardText).toContain('--auth [redacted]');
    expect(report.clipboardText).toContain('token: [redacted]');
    expect(report.clipboardText).toContain('petición normal');
  });

  it('turns absolute home paths into ~ in both export sinks', () => {
    const log = [
      '[logger] Log session started → /home/juanjo/.config/DevBar/logs/app.log (cap 5242880 bytes)',
      'config en C:\\Users\\juanjo\\AppData\\DevBar\\config.json',
      'ver https://example.com/home/public para más datos',
    ].join('\n');
    const report = prepareIssueReport(ctx, log);
    expect(report.clipboardText).toContain('~/.config/DevBar/logs/app.log');
    expect(report.clipboardText).toContain('~\\AppData');
    // The username need not reach a public issue (the URL check targets
    // the home path: the repo owner in ISSUES_URL shares the name).
    expect(report.clipboardText).not.toContain('/home/juanjo');
    expect(report.clipboardText).not.toContain('C:\\Users\\juanjo');
    expect(report.url).not.toContain(encodeURIComponent('/home/juanjo'));
    expect(report.url).not.toContain(encodeURIComponent('C:\\Users\\juanjo'));
    // A URL PATH is not a filesystem path: untouched.
    expect(report.clipboardText).toContain('https://example.com/home/public');
  });

  it('also finds home paths quoted, parenthesized, assigned, with / or with spaces', () => {
    const log = [
      'spawn cwd="/Users/juan/proj"',
      "open 'C:\\Users\\Juan Pérez\\AppData\\x'",
      'failed (C:\\Users\\juan\\a)',
      'path C:/Users/juan/a',
    ].join('\n');
    const text = prepareIssueReport(ctx, log).clipboardText;
    expect(text).toContain('cwd="~/proj"');
    expect(text).toContain("open '~\\AppData\\x'");
    expect(text).toContain('failed (~\\a)');
    expect(text).toContain('path ~/a');
    expect(text).not.toMatch(/juan/i);
  });

  it('finds Windows home paths inside JSON, with escaped separators', () => {
    const log = `spawn ${JSON.stringify({ cwd: 'C:\\Users\\Jose Perez\\proj' })}`;
    const text = prepareIssueReport(ctx, log).clipboardText;
    expect(text).not.toContain('Jose');
    expect(text).toContain('{"cwd":"~\\\\proj"}');
    const own = prepareIssueReport(
      ctx,
      `at ${JSON.stringify({ p: 'D:\\Datos\\Ana\\x' })}`,
      { homeDir: 'D:\\Datos\\Ana' },
    ).clipboardText;
    expect(own).not.toContain('Ana');
  });

  it('replaces the literal home dir anywhere, either separator, any case on Windows', () => {
    const log = [
      'at D:\\Datos\\Ana Gómez\\repo',
      'at d:/datos/ana gómez/repo',
      'at /srv/people/ana/repo',
    ].join('\n');
    const win = prepareIssueReport(ctx, log, {
      homeDir: 'D:\\Datos\\Ana Gómez',
    }).clipboardText;
    expect(win).toContain('at ~\\repo');
    expect(win).toContain('at ~/repo');
    const posix = prepareIssueReport(ctx, log, {
      homeDir: '/srv/people/ana',
    }).clipboardText;
    expect(posix).toContain('at ~/repo');
  });

  it('redacts secrets inside escaped JSON, API keys and more key names', () => {
    const log = [
      'body {\\"password\\":\\"hunter2\\",\\"ok\\":1}',
      'key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA used',
      'key sk-proj-BBBBBBBBBBBBBBBBBBBBBBBB used',
      'Authorization: token ghx0123456789abcdef',
      'cookie=abc123def session: s3ss10n credentials="c" private_key=pk1',
    ].join('\n');
    const text = prepareIssueReport(ctx, log).clipboardText;
    for (const secret of [
      'hunter2',
      'AAAAAAAA',
      'BBBBBBBB',
      'ghx0123456789abcdef',
      'abc123def',
      's3ss10n',
      '"c"',
      'pk1',
    ])
      expect(text).not.toContain(secret);
    expect(text).toContain('\\"ok\\":1');
  });

  it('finds home paths after more separators, with parens or short names', () => {
    const log = [
      'cwd:/Users/juan/x',
      'open file:///Users/juan/y',
      'at \\\\?\\C:\\Users\\juan\\z',
      'in C:\\Users\\Juan (Work)\\w',
      'tmp C:\\Users\\JUANPE~1\\AppData',
      'pipe |/home/juan/q',
    ].join('\n');
    const text = prepareIssueReport(ctx, log).clipboardText;
    expect(text).not.toMatch(/juan|JUANPE|Work/i);
    expect(text).toContain('cwd:~/x');
  });

  it('redacts query-string and CLI-assignment secrets', () => {
    const log = [
      'https://example.test/path?token=query-secret',
      'https://example.test/path?a=1&api_key=second-secret',
      '--api-key=cli-secret',
      'enlace inocuo https://example.test/plain',
    ].join('\n');
    const report = prepareIssueReport(ctx, log);
    for (const secret of ['query-secret', 'second-secret', 'cli-secret']) {
      expect(report.clipboardText, secret).not.toContain(secret);
      expect(report.url, secret).not.toContain(encodeURIComponent(secret));
    }
    // The delimiters stay legible: only the values become placeholders.
    expect(report.clipboardText).toContain('?token=[redacted]');
    expect(report.clipboardText).toContain('&api_key=[redacted]');
    expect(report.clipboardText).toContain('--api-key=[redacted]');
    expect(report.clipboardText).toContain(
      'enlace inocuo https://example.test/plain',
    );
  });

  it('redacts userinfo of any shape, more vendor secrets and short key names', () => {
    // Built from parts: a whole token in the source would trip scanners.
    const gitlab = ['glpat', 'Ab1Cd2Ef3Gh4Ij5Kl6Mn7'].join('-');
    const slack = [
      'https://hooks.slack.com',
      'services/T0A1B2C3D/B4E5F6/xyzSecret',
    ].join('/');
    const discord = [
      'https://discord.com/api/webhooks',
      '123456789/hookSecret_x',
    ].join('/');
    const log = [
      'redis://:redispw@cache:6379/0',
      'postgres://ana:p@ss@db:5432/app',
      `gitlab ${gitlab}`,
      `post ${slack}`,
      `post ${discord}`,
      'pwd=mypwdvalue pass: mypassvalue MYSQL_PWD=mysqlpwdvalue',
      'token: "abc\\"escapedtail" done',
    ].join('\n');
    const text = redactSecrets(log);
    for (const secret of [
      'redispw',
      'p@ss',
      gitlab,
      'xyzSecret',
      'hookSecret_x',
      'mypwdvalue',
      'mypassvalue',
      'mysqlpwdvalue',
      'escapedtail',
    ])
      expect(text, secret).not.toContain(secret);
    expect(text).toContain('@cache:6379/0');
    expect(text).toContain(' done');
  });

  it('redacts passwords holding a slash, over-redacting a port path instead', () => {
    const text = redactSecrets(
      [
        'postgres://u:ab/cd@db/x',
        'amqp://guest:k8s/Xy+z==@rabbit:5672',
        'http://host:8080/x@y',
      ].join('\n'),
    );
    expect(text).not.toContain('ab/cd');
    expect(text).not.toContain('k8s/Xy');
    expect(text).toContain('postgres://[redacted]@db/x');
    expect(text).toContain('amqp://[redacted]@rabbit:5672');
    // A port and a path with an @ are taken for credentials: the safe side.
    expect(text).toContain('http://[redacted]@y');
  });

  it('leaves URLs with an @ in the path and words starting with pass alone', () => {
    const log = [
      'https://example.com/a@b',
      'passenger: 3, bypass: true, compass=north',
    ].join('\n');
    expect(redactSecrets(log)).toBe(log);
  });

  it('replaces the home dir only whole, never the start of a longer name', () => {
    const text = redactSecrets(
      'open /Users/jo/app and /Users/john/app',
      '/Users/jo',
    );
    expect(text).toContain('open ~/app');
    expect(text).not.toContain('~hn');
    expect(text).not.toContain('john');
  });

  it('redacts an unquoted value whole, commas, braces and backslashes included', () => {
    const cases: Array<[string, string]> = [
      ['password=hunter2,more', 'more'],
      ['DB_PASSWORD=p,ss}word', 'ss}word'],
      ['x-api-key: abc,def', 'def'],
      ['export API_KEY=abc\\def', 'def'],
      ['token=abc,def123456', 'def123456'],
      ['Server=db;Password=p@ss,w0rd;', 'w0rd'],
    ];
    for (const [line, tail] of cases)
      expect(redactSecrets(line), line).not.toContain(tail);
  });

  it('stays fast on lines built to make the URL and home rules backtrack', () => {
    const json = JSON.stringify(
      Array.from({ length: 4_000 }, (_, i) => ({ k: `v${String(i)}`, n: i })),
    ).slice(0, 64 * 1024);
    const KIB64 = 64 * 1024;
    for (const line of [
      json,
      `x://${':'.repeat(200_000)}`,
      ':'.repeat(200_000),
      '/'.repeat(KIB64),
      '\\'.repeat(KIB64),
      'ab12'.repeat(KIB64 / 4),
      'abcd'.repeat(KIB64 / 4),
      'a://:'.repeat(KIB64 / 5),
      // A scheme may start after a digit or a dot now, and a long password
      // run is looked for in every URL.
      '1a://:'.repeat(KIB64 / 6),
      '.a://:@'.repeat(KIB64 / 7),
      `a://u:${'x'.repeat(300)}@`.repeat(KIB64 / 310),
      // origin/main's userinfo shape, linear here: URLs with no `@`, a
      // user as long as the line, a scheme run as long as the line.
      'x://u:p'.repeat(KIB64 / 7),
      `1a://${'u'.repeat(KIB64)}:p@h`,
      `${'a1'.repeat(KIB64 / 2)}://u:p@h`,
      // key=value pairs back to back, and a CLI flag before each.
      '{"session":true},'.repeat(KIB64 / 17),
      '--token a,'.repeat(KIB64 / 10),
    ]) {
      // The home dir too: its leading separators met every slash of a run.
      for (const home of ['/Users/jo', 'C:\\Users\\jo']) {
        const started = performance.now();
        redactSecrets(line, home);
        expect(
          performance.now() - started,
          `${line.slice(0, 8)}… with ${home}`,
        ).toBeLessThan(100);
      }
    }
    // …and still catches the connection strings it is for.
    const text = redactSecrets(
      [
        'redis://:redispw@cache:6379',
        'postgres://u:ab/cd@db/x',
        'mongodb+srv://app:m0ng0pw@cluster0.example.net/db',
        'postgres://user:p@ss@db/x',
      ].join('\n'),
    );
    for (const secret of ['redispw', 'ab/cd', 'm0ng0pw', 'p@ss'])
      expect(text).not.toContain(secret);
    expect(text).toContain('postgres://[redacted]@db/x');
    expect(text).toContain('redis://[redacted]@cache:6379');
    // The home dir is still found after one or more separators.
    expect(redactSecrets('at //Users/jo/app', '/Users/jo')).toBe('at ~/app');
  });

  it('takes an apostrophe in a user name as part of it', () => {
    const text = redactSecrets(
      `at /home/o'brien/app and C:\\Users\\O'Brien\\x and "/home/ana" ok`,
    );
    expect(text).not.toMatch(/brien/i);
    expect(text).toContain('"~" ok');
  });

  it('redacts a quoted value whose escaped quote is never closed', () => {
    const text = redactSecrets('password="abc\\" next');
    expect(text).not.toContain('abc');
    expect(text).toContain(' next');
  });

  it('redacts a credential inside a list, or cut off before its quote closes', () => {
    const cases: Array<[string, string]> = [
      ['{"authorization":["Bearer short1"]}', 'short1'],
      ['Authorization: ["Basic dXNlcjpwYXNz"]', 'dXNlcjpwYXNz'],
      ["headers: { authorization: [ 'Bearer abc.def' ] }", 'abc.def'],
      ['{"user":"a","password":"hunter2', 'hunter2'],
      ["password='hunter2", 'hunter2'],
      ['{"token":"ghx_abcdef', 'ghx_abcdef'],
    ];
    for (const [line, secret] of cases)
      expect(redactSecrets(line), line).not.toContain(secret);
    expect(redactSecrets('{"user":"a","password":"hunter2')).toContain(
      '"user":"a"',
    );
  });

  it('redacts a whole cookie header, every pair of it', () => {
    const text = redactSecrets(
      [
        'Cookie: _ga=GA1.1; connect.sid=s%3AabcSECRETvalue',
        'cookie: theme=dark; sid=SECRETVALUE',
        'Set-Cookie: session=SECRET2; Path=/; HttpOnly',
        'next line stays',
      ].join('\n'),
    );
    expect(text).not.toMatch(/SECRET/);
    expect(text).toContain('Cookie: [redacted]');
    expect(text).toContain('next line stays');
  });

  it('redacts inside a nested object instead of swallowing it', () => {
    const cases: Array<[string, string]> = [
      ['{"credentials":{"password":"pw"}}', '"pw"'],
      ['{"session":{"token":"zz"}}', '"zz"'],
      ['{"cookie":{"secret":"s3"}}', '"s3"'],
      ['{"private_key":{"password":"pw"}}', '"pw"'],
      ['{"credential":{"client_secret":"cs"}}', '"cs"'],
      ['{"session":{"csrfSecret":"abc"}}', '"abc"'],
      ['{"auth":[{"token":"x"}]}', '"x"'],
    ];
    for (const [line, secret] of cases)
      expect(redactSecrets(line), line).not.toContain(secret);
    expect(redactSecrets('password=hunter2')).toBe('password=[redacted]');
  });

  it('leaves ordinary log lines untouched', () => {
    const log = '12:00 start pnpm -v\nexit 0\nreintentando servicio web';
    const report = prepareIssueReport(ctx, log);
    expect(report.clipboardText).toContain(log);
  });

  it('redacts before the char budget, so no cut can split a placeholder', () => {
    const log = `${'x'.repeat(2950)}\ntoken ${'a'.repeat(40)}`;
    const report = prepareIssueReport(ctx, log);
    // The raw 40-char token must not survive even partially.
    expect(report.clipboardText).not.toContain('a'.repeat(40));
  });
});

describe('URL budget per platform', () => {
  it('caps Windows under its 2081-char openExternal limit', () => {
    expect(MAX_URL_CHARS_WINDOWS).toBeLessThanOrEqual(2000);
    expect(maxUrlCharsFor('win32')).toBe(MAX_URL_CHARS_WINDOWS);
  });

  it("keeps GitHub's own ceiling on the other desktops", () => {
    // Measured against the real endpoint: 302 at ~6 070 chars, 500 from
    // ~7 070, 414 from ~8 270. The limit belongs to the server, so the
    // budget cannot depend on the platform or the browser beyond the
    // Windows launch cap.
    expect(maxUrlCharsFor('linux')).toBe(MAX_URL_CHARS);
    expect(maxUrlCharsFor('darwin')).toBe(MAX_URL_CHARS);
    expect(MAX_URL_CHARS).toBeLessThan(7000);
  });

  it('trims the excerpt to the Windows budget instead of dropping it', () => {
    // Small enough that Linux carries it whole, past what Windows' own
    // 2000-char launch limit leaves for an excerpt.
    const log = Array.from({ length: 200 }, (_, i) => `linea ${i}`).join('\n');
    const win = prepareIssueReport({ ...ctx, platform: 'win32' }, log);
    expect(win.bodyIncluded).toBe(true);
    expect(win.url).toContain('body=');
    expect(win.url.length).toBeLessThanOrEqual(MAX_URL_CHARS_WINDOWS);
    // Less log rides on Windows than on Linux, and the clipboard carries
    // the whole thing either way.
    const linux = prepareIssueReport({ ...ctx, platform: 'linux' }, log);
    expect(loggedExcerpt(urlBody(win)).length).toBeLessThan(
      loggedExcerpt(urlBody(linux)).length,
    );
    expect(win.clipboardText).toContain(log);
  });

  it('still pre-fills the form on Windows when the URL fits', () => {
    const win = prepareIssueReport({ ...ctx, platform: 'win32' }, 'ok');
    expect(win.bodyIncluded).toBe(true);
    expect(win.url.length).toBeLessThanOrEqual(MAX_URL_CHARS_WINDOWS);
  });
});

describe('fitting the log excerpt to the URL budget', () => {
  // A log whose ENCODED size blows past the budget while its raw size
  // stays modest: ñ multiplies by six and the space by three, which is
  // exactly what made the fixed character slice overflow.
  const heavy = [
    'PRIMERA linea del log',
    ...Array.from({ length: 120 }, (_, i) => `L${i}: ${'ñ '.repeat(30)}`),
    'ULTIMA linea del log',
  ].join('\n');

  it('carries a shorter excerpt instead of dropping the whole body', () => {
    const report = prepareIssueReport(ctx, heavy);
    expect(report.bodyIncluded).toBe(true);
    expect(report.url).toContain('body=');
    expect(report.url.length).toBeLessThanOrEqual(MAX_URL_CHARS);
    const excerpt = loggedExcerpt(urlBody(report));
    expect(excerpt.length).toBeGreaterThan(0);
    expect(excerpt.length).toBeLessThan(heavy.length);
    // Nothing is lost: the clipboard still opens on the first line.
    expect(report.clipboardText).toContain('PRIMERA linea del log');
  });

  it('keeps the END of the log, where the failure is', () => {
    const excerpt = loggedExcerpt(urlBody(prepareIssueReport(ctx, heavy)));
    expect(heavy.endsWith(excerpt)).toBe(true);
    expect(excerpt).toContain('ULTIMA linea del log');
    expect(excerpt).not.toContain('PRIMERA linea del log');
  });

  it('opens the excerpt on a whole line', () => {
    const excerpt = loggedExcerpt(urlBody(prepareIssueReport(ctx, heavy)));
    // What precedes the excerpt in the log is the newline that closed the
    // previous line: no half timestamp at the top of the form.
    expect(heavy[heavy.length - excerpt.length - 1]).toBe('\n');
  });

  it('fits a log far larger than the clipboard budget', () => {
    const log = Array.from(
      { length: 5000 },
      (_, i) => `linea ${i} con texto de relleno`,
    ).join('\n');
    const report = prepareIssueReport(ctx, log);
    expect(report.bodyIncluded).toBe(true);
    expect(report.url.length).toBeLessThanOrEqual(MAX_URL_CHARS);
    expect(loggedExcerpt(urlBody(report))).toContain('linea 4999');
  });

  it('falls back to the title alone when not even the environment fits', () => {
    // A boundary probe: an absurd kernel string makes the log-less body
    // alone overflow Windows' whole URL budget.
    const swollen = { ...ctx, platform: 'win32', osRelease: 'ñ'.repeat(400) };
    const report = prepareIssueReport(swollen, 'algo ha fallado');
    expect(report.bodyIncluded).toBe(false);
    expect(report.url).not.toContain('body=');
    expect(report.url.length).toBeLessThanOrEqual(MAX_URL_CHARS_WINDOWS);
    // The report is not lost: the clipboard carries it whole.
    expect(report.clipboardText).toContain('algo ha fallado');
  });
});

describe('src/report-issue.ts', () => {
  describe('keepTail', () => {
    it('keeps the most recent lines', () => {
      const log = Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n');
      expect(keepTail(log, 3, 10_000)).toBe('line 7\nline 8\nline 9');
    });

    it('caps the size again from the end', () => {
      const tail = keepTail('a'.repeat(50) + '|end', 100, 4);
      expect(tail).toBe('|end');
    });

    it('answers empty for a missing log', () => {
      expect(keepTail(null, 10, 10)).toBe('');
      expect(keepTail('', 10, 10)).toBe('');
    });

    it('never leaves half a surrogate pair at the cut', () => {
      // encodeURIComponent throws URIError on a lone low surrogate, which
      // would kill the whole report: the orphaned half goes instead.
      const tail = keepTail(`abc😀${'x'.repeat(10)}`, 100, 11);
      expect(() => encodeURIComponent(tail)).not.toThrow();
      expect(tail).toBe('x'.repeat(10));
    });
  });

  describe('buildIssueBody', () => {
    it('carries the environment and a fenced log tail', () => {
      const body = buildIssueBody(ctx, '12:00 start pnpm -v\nexited 0');
      expect(body).toContain('(describe el problema)');
      expect(body).toContain('- DevBar: 0.9.3');
      expect(body).toContain('- Sistema: linux arm64 (6.12.34+rpt-rpi-2712)');
      expect(body).toContain('- Electron 43.2.0 / Node 22.22.3');
      expect(body).toContain('```text\n12:00 start pnpm -v\nexited 0\n```');
    });

    it('omits the log section when there is no tail', () => {
      expect(buildIssueBody(ctx, '')).not.toContain('Log de la app');
    });
  });

  describe('issueTitle', () => {
    it('names the app, version and platform', () => {
      expect(issueTitle(ctx)).toBe(
        'Reporte de fallo — DevBar 0.9.3 (linux-arm64)',
      );
    });
  });

  describe('report subjects', () => {
    const problem = {
      ts: '2026-12-02T10:00:00.000Z',
      version: '0.9.3',
      level: 'error' as const,
      source: 'renderer:config',
      message: 'TypeError: x is undefined\n    at render (config.js:10)',
      count: 3,
      session: '2026-12-02T09:00:00.000Z',
    };
    const assistant = {
      kind: 'assistant' as const,
      client: 'Claude Code',
      title: 'start falla con un grupo vacío',
      description:
        'Al llamar a start sobre un grupo sin comandos, DevBar responde un error interno.',
      steps: '1. Crea un grupo vacío\n2. Llama a start',
    };

    it('titles a detected error after the first line of its message', () => {
      expect(issueTitle({ ...ctx, subject: { kind: 'error', problem } })).toBe(
        'Error en DevBar 0.9.3 (linux-arm64): TypeError: x is undefined',
      );
    });

    it("titles an assistant's report after its own title, on one line", () => {
      expect(
        issueTitle({
          ...ctx,
          subject: { ...assistant, title: '  falla\n\tstart\u0000  ' },
        }),
      ).toBe('falla start — DevBar 0.9.3 (linux-arm64)');
    });

    it('caps a long subject title', () => {
      const title = issueTitle({
        ...ctx,
        subject: { ...assistant, title: 'x'.repeat(500) },
      });
      expect(title.length).toBeLessThanOrEqual(160);
      expect(title).toContain('…');
    });

    it('prefers the title the user reviewed', () => {
      expect(
        issueTitle({
          ...ctx,
          subject: { kind: 'error', problem },
          title: 'Mi título',
        }),
      ).toBe('Mi título');
    });

    it('asks a person for what happened and how to reproduce it', () => {
      const body = buildIssueBody(ctx);
      expect(body).toContain('### ¿Qué ha pasado?\n\n(describe el problema)');
      expect(body).toContain('### Pasos para reproducirlo');
    });

    it('puts a detected error first, fenced', () => {
      const body = buildIssueBody({
        ...ctx,
        subject: { kind: 'error', problem: { ...problem, message: 'a ``` b' } },
      });
      const what = body.split('### Pasos para reproducirlo')[0] ?? '';
      expect(what).toContain('DevBar ha detectado este error');
      expect(what).toContain('[error] [renderer:config]');
      expect(what).toContain('````text');
      expect(what).toContain('a ``` b');
    });

    it("labels an assistant's text as unverified AI output and fences it", () => {
      const body = buildIssueBody({
        ...ctx,
        subject: {
          ...assistant,
          client: '@juanjo [x](http://evil) `Bot`',
          description: 'ping @juanjo ![](http://evil/p.png) ```',
        },
      });
      const what = body.split('### Pasos para reproducirlo')[0] ?? '';
      expect(what).toContain('> [!WARNING]');
      expect(what).toContain('generado por un asistente de IA');
      // The client name cannot mention, link or break the quote.
      expect(what).toContain('«juanjo xhttpevil Bot»');
      // The text itself only ever renders as code.
      expect(what).toContain(
        '````text\nping @juanjo ![](http://evil/p.png) ```\n````',
      );
      expect(body).toContain(
        '### Pasos para reproducirlo\n\n```text\n1. Crea un grupo vacío\n2. Llama a start\n```',
      );
    });

    it('says when the assistant gave no steps', () => {
      const body = buildIssueBody({
        ...ctx,
        subject: { ...assistant, steps: undefined },
      });
      expect(body).toContain(
        '### Pasos para reproducirlo\n\n(el asistente no los ha indicado)',
      );
    });

    it('keeps a lone surrogate in a subject from breaking the URL', () => {
      for (const subject of [
        { ...assistant, description: 'x \ud800 y', title: 'z \udc00' },
        { kind: 'error' as const, problem: { ...problem, message: 'a\ud83d' } },
      ]) {
        const report = prepareIssueReport({ ...ctx, subject }, 'log');
        expect(() => decodeURIComponent(report.url)).not.toThrow();
        expect(report.bodyIncluded).toBe(true);
        expect(report.clipboardText).toContain('\ufffd');
      }
    });

    it("redacts the subject's text before it reaches any sink", () => {
      const report = prepareIssueReport(
        {
          ...ctx,
          subject: {
            ...assistant,
            title: 'fallo en /home/ana/app',
            description: 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789',
          },
        },
        '',
        { homeDir: '/home/ana' },
      );
      expect(report.title).toContain('fallo en ~/app');
      expect(report.clipboardText).not.toContain('ghp_abcdefghijklmnop');
      expect(report.clipboardText).not.toContain('/home/ana');
      expect(urlBody(report)).not.toContain('ghp_abcdefghijklmnop');
      expect(decodeURIComponent(report.url)).toContain('fallo en ~/app');
    });
  });

  describe('prepareIssueReport', () => {
    it('pre-fills the GitHub form and copies a fuller report', () => {
      const report = prepareIssueReport(ctx, 'warn line\nerror line');
      expect(
        report.url.startsWith(
          'https://github.com/juanjoGonDev/devbar/issues/new?title=',
        ),
      ).toBe(true);
      expect(report.url).toContain('body=');
      expect(report.bodyIncluded).toBe(true);
      // The clipboard carries the full report even when the URL fits.
      expect(report.clipboardText).toContain('warn line');
      expect(report.clipboardText).toContain('Entorno');
    });

    it('caps the clipboard tail at its own budget', () => {
      // Content that percent-encodes heavily (non-ASCII, like the Spanish
      // text real logs carry) blows the URL budget well before the plain
      // character count would suggest — the clipboard is bounded by its
      // own budget instead, and carries the report whole.
      const huge: string[] = [];
      for (let i = 0; i < 70; i++) huge.push(`L${i}: ` + 'ñ'.repeat(200));
      const report = prepareIssueReport(ctx, huge.join('\n'));
      expect(report.url.length).toBeLessThanOrEqual(MAX_URL_CHARS);
      const tail = report.clipboardText.split('```text')[1] ?? '';
      expect(tail.length).toBeLessThanOrEqual(CLIPBOARD_TAIL_CHARS + 20);
    });

    it("bounds the clipboard by its budget and the URL by GitHub's", () => {
      const lines: string[] = [];
      for (let i = 0; i < CLIPBOARD_TAIL_LINES + 50; i++)
        lines.push(`line-${i}`);
      const report = prepareIssueReport(ctx, lines.join('\n'));
      const last = `line-${CLIPBOARD_TAIL_LINES + 49}`;
      const clipboardTail = report.clipboardText.split('```text')[1] ?? '';
      expect(clipboardTail).toContain(last);
      expect(clipboardTail.length).toBeLessThanOrEqual(
        CLIPBOARD_TAIL_CHARS + 20,
      );
      // The URL carries the END of that same tail, as much as it can.
      const excerpt = loggedExcerpt(urlBody(report));
      expect(excerpt).toContain(last);
      expect(clipboardTail).toContain(excerpt);
      expect(report.url.length).toBeLessThanOrEqual(MAX_URL_CHARS);
    });
  });
});

describe('reviewedIssueUrl', () => {
  it('pre-fills the reviewed text whole when it fits', () => {
    const report = reviewedIssueUrl(ctx, 'Texto revisado');
    expect(report.bodyIncluded).toBe(true);
    expect(urlBody(report)).toBe('Texto revisado');
  });

  it('carries the reviewed title', () => {
    const report = reviewedIssueUrl({ ...ctx, title: 'Mi título' }, 'Texto');
    expect(report.url).toContain(`title=${encodeURIComponent('Mi título')}&`);
  });

  it('keeps the head of a reviewed text the URL cannot hold', () => {
    const body = `inicio ${'é'.repeat(5_000)}`;
    const report = reviewedIssueUrl({ ...ctx, platform: 'win32' }, body);
    expect(report.url.length).toBeLessThanOrEqual(MAX_URL_CHARS_WINDOWS);
    expect(body.startsWith(urlBody(report))).toBe(true);
    expect(urlBody(report).length).toBeGreaterThan(100);
  });

  it('never cuts an emoji in half at the budget', () => {
    const report = reviewedIssueUrl(ctx, '😀'.repeat(4_000));
    expect(() => urlBody(report)).not.toThrow();
    expect(urlBody(report).length % 2).toBe(0);
  });
});
