import { describe, expect, it } from 'vitest';
import { clockLabel, postponeAt } from '../renderer/postpone-choices.js';

const at = (day: number, hour: number, minute = 0): Date =>
  new Date(2026, 10, day, hour, minute);

describe('renderer/postpone-choices.ts', () => {
  it('puts «En 1 hora» one hour from now', () => {
    expect(postponeAt('hour', at(28, 12, 10))).toEqual(at(28, 13, 10));
  });

  it('puts «Esta noche» at 22:00 today, or tomorrow once past it', () => {
    expect(postponeAt('tonight', at(28, 12))).toEqual(at(28, 22));
    expect(postponeAt('tonight', at(28, 23))).toEqual(at(29, 22));
  });

  it('puts «Mañana» at the next 09:00: this morning’s, after midnight', () => {
    expect(postponeAt('tomorrow', at(28, 12))).toEqual(at(29, 9));
    expect(postponeAt('tomorrow', at(28, 2))).toEqual(at(28, 9));
  });

  it('puts «Otra hora» at its next occurrence', () => {
    expect(postponeAt('other', at(28, 12), '18:45')).toEqual(at(28, 18, 45));
    expect(postponeAt('other', at(28, 12), '08:00')).toEqual(at(29, 8));
    expect(postponeAt('other', at(28, 12), '12:00')).toEqual(at(29, 12));
  });

  it('has no «Otra hora» without a valid time', () => {
    expect(postponeAt('other', at(28, 12), '')).toBeNull();
    expect(postponeAt('other', at(28, 12), '25:00')).toBeNull();
  });

  it('labels a time as HH:MM', () => {
    expect(clockLabel(at(28, 9, 5))).toBe('09:05');
  });
});
