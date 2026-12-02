import { z } from 'zod';
import { defineTool, ToolError, type ToolDef } from './tool-kit.js';

/**
 * An assistant that finds a bug in DevBar proposes the report here. DevBar
 * shows the user a notice naming the assistant; the draft waits in main and
 * reaches GitHub only if the user reviews and publishes it from DevBar. The
 * draft is untrusted text: it is redacted, labelled as the assistant's and
 * rendered only as code in the report (src/report-issue.ts).
 */

const TITLE_MAX = 120;
const DESCRIPTION_MAX = 4000;
const STEPS_MAX = 2000;

const reportDevbarProblem = defineTool({
  name: 'report_devbar_problem',
  scope: 'read',
  title: 'Propose a DevBar bug report',
  description:
    "Propose a bug report about DevBar itself (not about the user's projects or services). DevBar shows the user a notice; the user reviews, edits and publishes the report on GitHub from DevBar. Nothing is published by this call. Never include secrets, tokens or personal data.",
  input: {
    title: z
      .string()
      .trim()
      .min(1)
      .max(TITLE_MAX)
      .describe('A short summary of the problem.'),
    description: z
      .string()
      .trim()
      .min(1)
      .max(DESCRIPTION_MAX)
      .describe('What happened, what you expected, and the error you saw.'),
    steps: z
      .string()
      .trim()
      .max(STEPS_MAX)
      .optional()
      .describe('How to reproduce it, if you know.'),
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  run: ({ title, description, steps }, ctx) => {
    if (!ctx.proposeReport({ title, description, steps }))
      return Promise.reject(
        new ToolError(
          'Ya propusiste un reporte hace poco; DevBar no acepta otro todavía. No lo repitas: el usuario ya tiene el aviso.',
        ),
      );
    return Promise.resolve({
      data: {
        status: 'shown_to_user',
        note: 'DevBar showed the user a notice with your report; nothing has been published. The user decides whether to edit and publish it. Do not propose it again.',
      },
      target: 'DevBar',
      summary: 'Propuso reportar un fallo de DevBar',
    });
  },
});

export const REPORT_TOOLS: readonly ToolDef[] = [reportDevbarProblem];
