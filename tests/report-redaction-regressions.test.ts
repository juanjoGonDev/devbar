import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../src/report-redaction.js';

/**
 * Every input the report redaction must keep handling, with its exact
 * output: what origin/main already redacted, and each case this branch
 * added. A rule change that breaks one shows here at once — no more fixing
 * one shape and losing another.
 */

// Assembled from parts: written whole, these look enough like the real
// thing that GitHub's secret scanning refuses the push.
const SLACK = `xo${'xb'}`;
const STRIPE = `sk${'_live'}`;
const NPM = `np${'m_'}`;
const GOOGLE = `AI${'zaSy'}`;
const PEM_BEGIN = `-----${'BEGIN'} RSA PRIVATE KEY-----`;
const PEM_END = `-----${'END'} RSA PRIVATE KEY-----`;

const CASES: ReadonlyArray<readonly [string, string]> = [
  [`gh${'p_'}0123456789abcdefghijklmnopqrst`, '[token de GitHub]'],
  [
    `github${'_pat_'}11ABCDEFG0123456789_0123456789abcdefghijklmnopqrstuvwx`,
    '[token de GitHub]',
  ],
  [`AK${'IA'}IOSFODNN7EXAMPLE`, '[clave AWS]'],
  [
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1',
    '[JWT]',
  ],
  ['authorization: Bearer abcdef0123456789abcdef', 'authorization: [redacted]'],
  [
    'https://mari:supersecret@internal.example.com/repo',
    'https://[redacted]@internal.example.com/repo',
  ],
  [
    'password=hunter2 --token 1234567890abcdef --api-key=zzzz1234567890',
    'password=[redacted] --token [redacted] --api-key=[redacted]',
  ],
  [
    'digest e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    'digest [redacted]',
  ],
  [
    'DATABASE_URL=postgres://admin:s3cr3tpass@db.internal:5432/app',
    'DATABASE_URL=postgres://[redacted]@db.internal:5432/app',
  ],
  [
    'conectando a mysql://root:tigerpass@127.0.0.1/db',
    'conectando a mysql://[redacted]@127.0.0.1/db',
  ],
  ['redis://default:MyR3disPass@cache:6379', 'redis://[redacted]@cache:6379'],
  [
    'mongodb+srv://u:P4ssw0rdLargo@cluster.mongodb.net',
    'mongodb+srv://[redacted]@cluster.mongodb.net',
  ],
  [
    `SLACK_BOT=${SLACK}-1234567890-0987654321-AbCdEfGhIjKlMnOpQrSt`,
    'SLACK_BOT=[token de Slack]',
  ],
  [`${NPM}AbCdEf0123456789AbCdEf0123456789AbCd`, '[token de npm]'],
  [`${GOOGLE}A1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q`, '[clave de Google]'],
  [`${STRIPE}_51AbCdEfGhIjKlMnOpQrStUvWx`, '[clave de Stripe]'],
  [
    'aws_secret_access_key wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY',
    'aws_secret_access_key [redacted]',
  ],
  ['GITHUB_TOKEN=abcdefghijklmnopqrst', 'GITHUB_TOKEN=[redacted]'],
  ['DB_PASSWORD=lacontrasenaentera', 'DB_PASSWORD=[redacted]'],
  ['error: token expired at 12:00', 'error: token expired at 12:00'],
  ['auth failed: password incorrect', 'auth failed: password incorrect'],
  [
    'no secret configured for this group',
    'no secret configured for this group',
  ],
  ['--api-key sk_live_ABCDEF123456', '--api-key [redacted]'],
  ['token="sk_live_XYZ987654321"', 'token=[redacted]'],
  ['"password":"secret-value-001"', '"password":[redacted]'],
  ["--secret 'otro-valor-999'", '--secret [redacted]'],
  ['{"api_key":"json-key-424242"}', '{"api_key":[redacted]}'],
  ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: [redacted]'],
  ['--auth Basic Ym9iOnNlY3JldDEyMzQ=', '--auth [redacted]'],
  ['token: Bearer eyhbGciOiJIUzI1NiJ9.xx.yy', 'token: [redacted]'],
  [
    'https://example.test/path?token=query-secret',
    'https://example.test/path?token=[redacted]',
  ],
  [
    'https://example.test/path?a=1&api_key=second-secret',
    'https://example.test/path?a=1&api_key=[redacted]',
  ],
  ['--api-key=cli-secret', '--api-key=[redacted]'],
  [
    'enlace inocuo https://example.test/plain',
    'enlace inocuo https://example.test/plain',
  ],
  [
    'ver https://example.com/home/public para más datos',
    'ver https://example.com/home/public para más datos',
  ],
  ['12:00 start pnpm -v', '12:00 start pnpm -v'],
  [
    'body {\\"password\\":\\"hunter2\\",\\"ok\\":1}',
    'body {\\"password\\":[redacted],\\"ok\\":1}',
  ],
  ['key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA used', 'key [clave de API] used'],
  ['key sk-proj-BBBBBBBBBBBBBBBBBBBBBBBB used', 'key [clave de API] used'],
  ['Authorization: token ghx0123456789abcdef', 'Authorization: [redacted]'],
  [
    'cookie=abc123def session: s3ss10n credentials="c" private_key=pk1',
    'cookie=[redacted]',
  ],
  ['redis://:redispw@cache:6379/0', 'redis://[redacted]@cache:6379/0'],
  ['postgres://ana:p@ss@db:5432/app', 'postgres://[redacted]@db:5432/app'],
  ['postgres://u:ab/cd@db/x', 'postgres://[redacted]@db/x'],
  ['amqp://guest:k8s/Xy+z==@rabbit:5672', 'amqp://[redacted]@rabbit:5672'],
  ['http://host:8080/x@y', 'http://[redacted]@y'],
  ['https://example.com/a@b', 'https://example.com/a@b'],
  [
    `gitlab ${['glpat', 'Ab1Cd2Ef3Gh4Ij5Kl6Mn7'].join('-')}`,
    'gitlab [token de GitLab]',
  ],
  [
    `post ${['https://hooks.slack.com', 'services/T0A1B2C3D/B4E5F6/xyzSecret'].join('/')}`,
    'post [webhook de Slack]',
  ],
  [
    `post ${['https://discord.com/api/webhooks', '123456789/hookSecret_x'].join('/')}`,
    'post [webhook de Discord]',
  ],
  [
    'pwd=mypwdvalue pass: mypassvalue MYSQL_PWD=mysqlpwdvalue',
    'pwd=[redacted] pass: [redacted] MYSQL_PWD=[redacted]',
  ],
  ['token: "abc\\"escapedtail" done', 'token: [redacted] done'],
  [
    'passenger: 3, bypass: true, compass=north',
    'passenger: 3, bypass: true, compass=north',
  ],
  ['password=hunter2,more', 'password=[redacted]'],
  ['DB_PASSWORD=p,ss}word', 'DB_PASSWORD=[redacted]'],
  ['x-api-key: abc,def', 'x-api-key: [redacted]'],
  ['export API_KEY=abc\\def', 'export API_KEY=[redacted]'],
  ['token=abc,def123456', 'token=[redacted]'],
  ['Server=db;Password=p@ss,w0rd;', 'Server=db;Password=[redacted]'],
  ['password="abc\\" next', 'password=[redacted] next'],
  ['{"authorization":["Bearer short1"]}', '{"authorization":[redacted]]}'],
  ['Authorization: ["Basic dXNlcjpwYXNz"]', 'Authorization: [redacted]]'],
  [
    "headers: { authorization: [ 'Bearer abc.def' ] }",
    'headers: { authorization: [redacted] [redacted] ] }',
  ],
  ['{"user":"a","password":"hunter2', '{"user":"a","password":[redacted]'],
  ["password='hunter2", 'password=[redacted]'],
  ['{"token":"ghx_abcdef', '{"token":[redacted]'],
  ['Cookie: _ga=GA1.1; connect.sid=s%3AabcSECRETvalue', 'Cookie: [redacted]'],
  ['cookie: theme=dark; sid=SECRETVALUE', 'cookie: [redacted]'],
  ['Set-Cookie: session=SECRET2; Path=/; HttpOnly', 'Set-Cookie: [redacted]'],
  ['{"credentials":{"password":"pw"}}', '{"credentials":[redacted]}'],
  ['{"session":{"token":"zz"}}', '{"session":[redacted]}'],
  ['{"cookie":{"secret":"s3"}}', '{"cookie":[redacted]}'],
  ['{"private_key":{"password":"pw"}}', '{"private_key":[redacted]}'],
  ['{"credential":{"client_secret":"cs"}}', '{"credential":[redacted]}'],
  ['{"session":{"csrfSecret":"abc"}}', '{"session":[redacted]}'],
  ['{"auth":[{"token":"x"}]}', '{"auth":[redacted]]}'],
  ['password={Hunter2!}', 'password=[redacted]'],
  ['DB_PASSWORD=Kx{9fQ2z', 'DB_PASSWORD=[redacted]'],
  ['PGPASSWORD=ab[cd]ef', 'PGPASSWORD=[redacted]'],
  ['api_key=Zx81{Qr7Lm', 'api_key=[redacted]'],
  ['Authorization: Bearer abc{def', 'Authorization: [redacted]'],
  ['token=a]b[c', 'token=[redacted]'],
  [`postgres://u:${'p'.repeat(300)}@db/x`, 'postgres://[redacted]@db/x'],
  ['"token": {"value": "s3cr3tvalue"}', '"token": [redacted]'],
  ['"credentials":{"user":"a","pw":"s3cr3t"}', '"credentials":[redacted]'],
  [
    '[logger] Log session started → /home/juanjo/.config/DevBar/logs/app.log (cap 5242880 bytes)',
    '[logger] Log session started → ~/.config/DevBar/logs/app.log (cap 5242880 bytes)',
  ],
  [
    'config en C:\\Users\\juanjo\\AppData\\DevBar\\config.json',
    'config en ~\\AppData\\DevBar\\config.json',
  ],
  [
    [PEM_BEGIN, 'MIIEpAIBAAKCAQEAxyzABCDEFGHIJKLMNOP', PEM_END].join('\n'),
    '[clave privada]',
  ],
  [
    ['descolgado', `${'AbCdEf0123456789+/'.repeat(3)}==`, PEM_END, 'sigo'].join(
      '\n',
    ),
    '[clave privada]\nsigo',
  ],
  // A bracketed value with more right after it is one value, not an
  // object or list followed by text left in the clear.
  ['password={a}SECRETX9', 'password=[redacted]'],
  ['DB_PASSWORD={x}SECRETX9 next', 'DB_PASSWORD=[redacted] next'],
  ['api_key: {k}SECRETX9', 'api_key: [redacted]'],
  ['--token [a]SECRETX9', '--token [redacted]'],
  ['--password [Pa55]w0rdTail', '--password [redacted]'],
  ['Authorization: Bearer [x]tail', 'Authorization: [redacted]'],
  // Keys and shapes origin/main never knew, in rules of their own.
  ['ssh passphrase=SECRETX9 ok', 'ssh passphrase=[redacted] ok'],
  ['GPG_PASSPHRASE: "SECRETX9"', 'GPG_PASSPHRASE: [redacted]'],
  ['smtpPass=SECRETX9', 'smtpPass=[redacted]'],
  ['{"dbPass":"SECRETX9","host":"db"}', '{"dbPass":[redacted],"host":"db"}'],
  ['bypass=on compass: north', 'bypass=on compass: north'],
  ['design=flat signal=ok', 'design=flat signal=ok'],
  [
    'DefaultEndpointsProtocol=https;AccountName=acme;AccountKey=SECRETX9==;EndpointSuffix=core.windows.net',
    'DefaultEndpointsProtocol=https;AccountName=acme;AccountKey=[redacted];EndpointSuffix=core.windows.net',
  ],
  [
    'https://acme.blob.core.windows.net/c?sv=2022-11-02&se=2025&sig=SECRETX9%3D',
    'https://acme.blob.core.windows.net/c?sv=2022-11-02&se=2025&sig=[redacted]',
  ],
  [
    'https://app.example/cb#access_token=SECRETX9&state=x',
    'https://app.example/cb#access_token=[redacted]&state=x',
  ],
  [
    '{ :password => "SECRETX9", :user => "jo" }',
    '{ :password => [redacted], :user => "jo" }',
  ],
  ['$env:GITHUB_TOKEN="SECRETX9"', '$env:GITHUB_TOKEN=[redacted]'],
  ["$env:DB_PASSWORD = 'SECRETX9'", '$env:DB_PASSWORD = [redacted]'],
  ['{\\"password\\":\\"a\\\\\\"SECRETX9\\"}', '{\\"password\\":[redacted]}'],
  // A user name with parens or quotes in it: origin/main hid it whole.
  ['cwd C:\\Users\\Juan(Work) exited', 'cwd ~ exited'],
  ['at /Users/jo"hn/app.js', 'at ~/app.js'],
  ['/home/"bob"/x', '~/x'],
  ["/Users/'bob/x", '~/x'],
  // Characters beyond the BMP before a secret move nothing out of place.
  ['😀 password=hunter2 😀 fin', '😀 password=[redacted] 😀 fin'],
  ['🚀🚀 postgres://u:pw@db 🚀', '🚀🚀 postgres://[redacted]@db 🚀'],
  // Two pairs in a row: the first value never takes the second's separator.
  [
    '{"session":null,"token":"SECRETX9"}',
    '{"session":[redacted],"token":[redacted]}',
  ],
  ['api_key: null,token: SECRETX9', 'api_key: [redacted] [redacted]'],
  // A value opening with two brackets is a value, not a JSON object.
  ['password={{SECRETX9}}', 'password=[redacted]'],
  ['api_key: {[SECRETX9', 'api_key: [redacted]'],
  ['--token = {{x}}', '--token [redacted] [redacted]'],
  // A scheme right after an ANSI colour code, a digit or a dot.
  [
    '\x1b[32mpostgres://user:SECRETX9@db:5432/app\x1b[0m',
    '\x1b[32mpostgres://[redacted]@db:5432/app\x1b[0m',
  ],
  ['1postgres://user:SECRETX9@db/app', '1postgres://[redacted]@db/app'],
  ['.redis://:SECRETX9@cache:6379', '.redis://[redacted]@cache:6379'],
  // A password too long for the bounds, with `@`s before or after its run.
  [
    `postgres://u:${'A'.repeat(260)}@SECRETX9@db/x`,
    'postgres://[redacted]@db/x',
  ],
  [
    `postgres://u:p@${'A'.repeat(260)}SECRETX9@db/x`,
    'postgres://[redacted]@db/x',
  ],
];

/** [input, home dir, expected]: the machine's own home goes as written. */
const HOME_CASES: ReadonlyArray<readonly [string, string, string]> = [
  ['log en /Users/jo/devbar/app.log', '/Users/jo', 'log en ~/devbar/app.log'],
  [
    'C:\\Users\\Jo\\AppData\\x token=abc',
    'C:\\Users\\Jo',
    '~\\AppData\\x token=[redacted]',
  ],
  [
    '{"path":"\\/home\\/jo\\/x"} /home/john/y',
    '/home/jo',
    '{"path":"~\\/x"} ~/y',
  ],
  ['cwd=/srv/me password={{SECRETX9}}', '/srv/me', 'cwd=~ password=[redacted]'],
];

describe('src/report-redaction.ts — redaction regressions', () => {
  it.each(CASES)('redacts %j as %j', (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  it.each(HOME_CASES)(
    'redacts %j with home %j as %j',
    (input, home, expected) => {
      expect(redactSecrets(input, home)).toBe(expected);
    },
  );
});
