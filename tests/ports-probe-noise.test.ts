import { describe, expect, it } from 'vitest';
import { createProbeNoise } from '../src/ports/probe-noise.js';

const ID = 'cmd:g:api';
const is404 = (line: string): boolean => line.includes('404');
const isTls = (line: string): boolean => line.includes('TLS');

describe('src/ports/probe-noise.ts', () => {
  it('mutes the matching lines of one process until its window ends', () => {
    let now = 0;
    const noise = createProbeNoise(() => now);
    noise.mute(ID, 100, is404);
    expect(noise.isNoise(ID, 'GET / 404')).toBe(true);
    expect(noise.isNoise(ID, 'ERROR boom')).toBe(false);
    expect(noise.isNoise('cmd:g:web', 'GET / 404')).toBe(false);
    now = 100;
    expect(noise.isNoise(ID, 'GET / 404')).toBe(false);
  });

  it('keeps a wider window when a narrower one is added for the same process', () => {
    let now = 0;
    const noise = createProbeNoise(() => now);
    noise.mute(ID, 100, is404);
    noise.mute(ID, 50, isTls);
    expect(noise.isNoise(ID, 'GET / 404')).toBe(true);
    expect(noise.isNoise(ID, 'TLS handshake error')).toBe(true);
    now = 60;
    expect(noise.isNoise(ID, 'GET / 404')).toBe(true);
    expect(noise.isNoise(ID, 'TLS handshake error')).toBe(false);
  });
});
