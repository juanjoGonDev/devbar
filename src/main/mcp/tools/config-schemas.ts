import { z } from 'zod';
import { CONFIRM_REASON_MAX } from '../../../domain-types.js';
import type { TemporaryLifetime } from '../../../ipc-contract/mcp-api.js';

/**
 * The input shapes of the configuration tools. They check types and ranges so
 * an assistant gets a precise error early; the app's own normalizers and
 * validators (the ones Settings goes through) still have the last word.
 */

export const reason = z
  .string()
  .max(500)
  .optional()
  .describe('Why, in a few words: shown to the user next to the diff.');

/** The longest `temporary_seconds`: 30 days. */
const MAX_TEMPORARY_SECONDS = 2_592_000;

/** What the create_* tools take to make an item temporary, and when it goes. */
export const TEMPORARY_INPUT = {
  temporary: z
    .boolean()
    .optional()
    .describe(
      'true for a throwaway/experimental item: DevBar removes it by itself (a group with everything in it) when `temporary_until` says, so never delete it yourself. Kept, and no longer temporary, if a non-temporary workflow still uses it.',
    ),
  temporary_until: z
    .enum([
      'devbar_closes',
      'session_ends',
      'after_run',
      'after_time',
    ] as const satisfies readonly TemporaryLifetime[])
    .optional()
    .describe(
      'When DevBar removes it (needs `temporary: true`). `devbar_closes` (default): when DevBar quits, or at its next start after a crash — fine for a day of work, but it lingers on a machine where DevBar never quits, and unfinished work goes when the computer shuts down. `session_ends`: when this MCP session ends — scratch for this conversation only, gone if it ends or reconnects. `after_run` (commands, actions and workflows only): when a run of it ends (an action finishing, a command process stopping for any reason, a workflow run ending), or `temporary_seconds` later — good for one-shot tasks and always-on machines, but never removed if it never runs. `after_time`: `temporary_seconds` from now, surviving restarts — good for multi-day work and always-on machines, but removed when due even if still useful (a running one is stopped). Whatever DevBar removed is listed by list_removed_temporary_items while its activity history keeps it, to recreate with create_*.',
    ),
  temporary_seconds: z
    .number()
    .int()
    .min(1)
    .max(MAX_TEMPORARY_SECONDS)
    .optional()
    .describe(
      'Seconds, up to 2592000 (30 days). Required with `after_time` (how long until it goes); optional with `after_run` (how long after a run ends; a new run meanwhile restarts the wait). Not allowed with the other lifetimes.',
    ),
};

const env = z
  .union([
    z.record(z.string(), z.string()),
    z.array(
      z.object({
        key: z.string().min(1),
        value: z.string(),
        enabled: z.boolean().optional(),
      }),
    ),
  ])
  .describe(
    'Environment variables: `{ "KEY": "value" }` or `[{ key, value, enabled }]`. Replaces the whole list.',
  );

const image = z
  .object({
    base64: z
      .string()
      .min(1)
      .max(7_000_000)
      .describe('The file, base64-encoded.'),
    mime: z.enum(['image/png', 'image/jpeg', 'image/svg+xml']),
    name: z.string().max(80).optional(),
  })
  .describe(
    'An image to use as the icon (PNG/JPEG up to 5 MB, SVG up to 1 MB); scaled to 64 px and stored in the icon library.',
  );

const icon = z
  .string()
  .min(1)
  .max(100)
  .describe(
    'A Lucide icon name (e.g. "server", "database"), or `img:<id>` for an uploaded image.',
  );

const iconColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .nullable()
  .describe('`#rrggbb`, or null to follow the text colour.');

const days = z
  .array(z.number().int().min(0).max(6))
  .describe('0 = Sunday … 6 = Saturday; [] = every day.');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const interval = z.object({
  every: z.number().int().min(1).max(10_000),
  unit: z.enum(['minutes', 'hours', 'days']),
  window: z.object({ from: time, to: time }).nullable().optional(),
  days: days.optional(),
});

const rules = z.array(z.object({ time, days }));

const schedule = z
  .object({
    enabled: z.boolean(),
    rules: rules.optional(),
    interval: interval.nullable().optional(),
  })
  .describe(
    'When it runs on its own: weekday + time rules, or an interval («cada N»).',
  );

const confirmFields = {
  confirm: z.boolean().optional().describe('Ask in DevBar before each start.'),
  confirmSecs: z.number().int().min(1).max(3600).nullable().optional(),
  confirmOnTimeout: z.enum(['confirm', 'cancel']).optional(),
  confirmReason: z
    .string()
    .max(CONFIRM_REASON_MAX)
    .optional()
    .describe('Why it asks first: shown in the confirmation dialog.'),
};

const runFields = {
  command: z.string().min(1).max(10_000).describe('The command line.'),
  args: z.array(z.string().max(10_000)).max(200).optional(),
  env: env.optional(),
  terminal: z
    .enum(['default', 'pty', 'pipe'])
    .optional()
    .describe(
      '`pty`: a pseudo-terminal (it can ask, colours on); `pipe`: plain pipes; `default`: the global setting.',
    ),
};

export const GROUP_INPUT = {
  name: z.string().min(1).max(200).optional(),
  icon: icon.optional(),
  iconColor: iconColor.optional(),
  image: image.optional(),
  folder: z
    .string()
    .min(1)
    .max(4096)
    .optional()
    .describe('The project folder (`~` allowed).'),
  mode: z
    .enum(['single', 'multi'])
    .optional()
    .describe('`single`: one command at a time.'),
  env: env.optional(),
  hiddenInTray: z.boolean().optional(),
  waitForPipeline: z.boolean().optional(),
};

export const COMMAND_INPUT = {
  name: z.string().min(1).max(200).optional(),
  icon: icon.optional(),
  iconColor: iconColor.optional(),
  image: image.optional(),
  ...runFields,
  command: runFields.command.optional(),
  cwd: z
    .string()
    .max(4096)
    .nullable()
    .optional()
    .describe('Working folder; null = the group folder.'),
  autoStart: z.boolean().optional(),
  schedule: schedule.optional(),
  link: z
    .object({
      mode: z.enum(['auto', 'custom', 'none']),
      path: z.string().max(2000).optional(),
      url: z.string().max(2000).optional(),
    })
    .optional(),
  warnRegex: z.string().max(1000).optional(),
  errorRegex: z.string().max(1000).optional(),
  maxLogLines: z.number().int().min(100).max(50_000).nullable().optional(),
  ...confirmFields,
};

export const ACTION_INPUT = {
  name: z.string().min(1).max(200).optional(),
  icon: icon.optional(),
  iconColor: iconColor.optional(),
  image: image.optional(),
  ...runFields,
  command: runFields.command.optional(),
  inheritGroupEnv: z.boolean().optional(),
  schedule: schedule.optional(),
  ...confirmFields,
};

export const PRESCRIPT_INPUT = {
  name: z.string().min(1).max(200).optional(),
  ...runFields,
  command: runFields.command.optional(),
  inheritGroupEnv: z.boolean().optional(),
  timeoutMs: z.number().int().min(1000).max(86_400_000).nullable().optional(),
  ...confirmFields,
};

const trigger = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manual'), confirm: z.boolean().optional() }),
  z.object({ kind: z.literal('startup') }),
  z.object({
    kind: z.literal('schedule'),
    schedule: z.object({
      rules: rules.optional(),
      interval: interval.nullable().optional(),
    }),
  }),
]);

const graph = z
  .object({
    blocks: z
      .array(
        z.object({
          id: z.string().min(1).max(100),
          scripts: z
            .array(z.object({ group: z.string(), script: z.string() }))
            .min(1)
            .describe(
              'Pre-scripts by group and script id or name; two or more run in parallel.',
            ),
          requireAll: z
            .boolean()
            .optional()
            .describe(
              '«Todos OK» (default true): one failure fails the block.',
            ),
          x: z.number().optional(),
          y: z.number().optional(),
        }),
      )
      .max(200),
    edges: z
      .array(z.object({ from: z.string(), to: z.string() }))
      .max(1000)
      .describe(
        '`to` waits for `from`; `from` may be "trigger". A block with no incoming edge never runs.',
      ),
  })
  .describe('The pre-script graph (a DAG). Replaces the whole graph.');

export const WORKFLOW_INPUT = {
  name: z.string().min(1).max(200).optional(),
  enabled: z.boolean().optional(),
  hidden: z.boolean().optional(),
  trigger: trigger.optional(),
  graph: graph.optional(),
};

export type GraphInput = z.infer<typeof graph>;
export type TriggerInput = z.infer<typeof trigger>;
export type ImageInput = z.infer<typeof image>;
