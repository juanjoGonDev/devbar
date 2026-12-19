export const ESCALATION_MIN_SECONDS = { default: 60, min: 10, max: 600 };
export const AUTONOMY_MAX_HOURS = { default: 0, min: 0, max: 720 };
export const ASK_TIMEOUT_SECS = { default: 60, min: 1, max: 600 };

export function clampSetting(
  value: unknown,
  range: { default: number; min: number; max: number },
): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return range.default;
  return Math.min(range.max, Math.max(range.min, Math.floor(value)));
}
