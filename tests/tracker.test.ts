import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { kageChecksum } from '../src/core/checksum';
import { parseSave, type SaveVersion } from '../src/core/format';
import { MARK_MATRIX } from '../src/core/domain';
import { ACHIEVEMENTS } from '../src/data';
import { derive, COUNTER_GOALS, MARK_TOTAL } from '../src/model';
import { itemState } from '../src/overlay-items';
import { normalizeOverlay, overlayQuery, parseOverlayParams } from '../src/overlay-config';
import { collectEvents } from '../src/live';

vi.hoisted(() => {
  vi.stubGlobal('location', new URL('http://127.0.0.1:35455'));
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('navigator', { language: 'en' });
});

function updateChecksum(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  view.setUint32(bytes.length - 4, kageChecksum(bytes, 16, bytes.length - 4), true);
  return bytes;
}

function fixture(version: SaveVersion, achievements = 642, counters = 523) {
  const bytes = Array.from(new TextEncoder().encode('ISAACNGSAVE' + version + '  '));
  function u32(...values: number[]) {
    for (const n of values) bytes.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24);
  }
  u32(0);
  const counts = [achievements, counters, 14, 733, 7, 104, 46, 27, 2, version === '10R' ? 81 : 80];
  counts.forEach((count, i) => {
    u32(i + 1, i === 0 ? count : count * 4, count);
    bytes.push(...Array(count * ([2, 3, 8, 9].includes(i + 1) ? 4 : 1)).fill(0));
  });
  u32(11, 0, 4, 4, 0, 2, 0, 3, 0, 1, 0);
  if (version === '10R') {
    u32(12, 37, 37);
    bytes.push(...Array(37).fill(0));
  }
  u32(14, 0);
  return updateChecksum(new Uint8Array(bytes));
}

function patch(bytes: Uint8Array, offset: number, value: number) {
  new DataView(bytes.buffer, bytes.byteOffset).setUint32(offset, value, true);
  return updateChecksum(bytes);
}

describe.each(['09R', '10R'] as const)('%s', (version) => {
  it('reads the entire snapshot without retaining or modifying the input', () => {
    const bytes = Buffer.from(fixture(version));
    const input = Buffer.concat([Buffer.alloc(7), bytes, Buffer.alloc(3)]).subarray(7, bytes.length + 7);
    const parsed = parseSave(input);
    expect(parsed.version).toBe(version);
    expect(parsed.edition).toBe('repentance-plus');
    expect(parsed.save.counters).toHaveLength(523);
    expect(derive(parsed.save).deadGod).toEqual({ done: 0, total: 641 });
    parsed.save.achievements[1] = 1;
    expect(input.equals(bytes)).toBe(true);
  });

  it('counts valid achievements, collectibles, challenges and hard marks only', () => {
    const { save } = parseSave(fixture(version));
    save.achievements.fill(1);
    save.collectibles.fill(1);
    save.challenges.fill(1);
    for (const index of MARK_MATRIX.flat()) save.counters[index] = 2;
    const all = derive(save);
    expect(all.isDeadGod).toBe(true);
    expect(all.challenges).toEqual({ done: 45, total: 45 });
    expect(all.marksHard).toEqual({ done: 408, total: 408 });
    expect(all.onlineMarksHard.done).toBe(0);
    expect(itemState('ach', all)).toEqual({ done: true, goal: 641, value: 641 });
    expect(itemState('items', all)).toEqual({ done: true, goal: 722, value: 722 });
    expect(itemState('hard', all)).toEqual({ done: true, goal: 408, value: 408 });
    expect(ACHIEVEMENTS.at(-1)?.name).toBe('Item Descriptions');
  });

  it('uses the game counter indexes for every threshold and the matching OBS tile', () => {
    const { save } = parseSave(fixture(version));
    const indexes = [14, 193, 201, 202, 495, 192, 17, 7, 18, 494, 200, 20, 3, 1, 11, 15, 13, 158, 493];
    expect(COUNTER_GOALS.map((goal) => goal.counterIndex)).toEqual(indexes);
    for (const goal of COUNTER_GOALS) {
      const key = 'c' + goal.achievementId;
      save.counters[goal.counterIndex] = goal.goal - 1;
      expect(itemState(key, derive(save))).toEqual({ done: false, value: goal.goal - 1, goal: goal.goal });
      save.counters[goal.counterIndex] = goal.goal + 4;
      expect(itemState(key, derive(save))).toEqual({ done: true, value: goal.goal, goal: goal.goal });
      save.counters[goal.counterIndex] = 0;
      save.achievements[goal.achievementId] = 1;
      expect(itemState(key, derive(save)).done).toBe(true);
    }
  });

  it('validates lengths, flags, checksum and section order', () => {
    const bytes = fixture(version);
    const bestiary = bytes.length - (version === '10R' ? 101 : 52);
    expect(() => parseSave(patch(bytes.slice(), 24, 641))).toThrow(/chunk/);
    expect(() => parseSave(patch(bytes.slice(), 32, 2))).toThrow(/flag/);
    expect(() => parseSave(patch(bytes.slice(), bestiary + 12, 2))).toThrow(/bestiary/);
    expect(() => parseSave(patch(bytes.slice(), bestiary + 4, 4))).toThrow(/bestiary/);
    expect(() => parseSave(patch(bytes.slice(), bestiary + 8, 6))).toThrow(/bestiary/);
    expect(() => parseSave(patch(bytes.slice(), 678, 0xffffffff))).toThrow(/chunk/);
    expect(() => parseSave(bytes.slice(0, -1))).toThrow(/truncated/);
    expect(() => parseSave(new Uint8Array([...bytes, 0]))).toThrow(/trailing/);
    bytes[33] ^= 1;
    expect(() => parseSave(bytes)).toThrow(/checksum/);
  });
});

it('matches the 10R checksum and rejects absent, undersized and extra stage records', () => {
  const b = fixture('10R');
  expect(b.length).toBe(4118);
  expect(new DataView(b.buffer).getUint32(b.length - 4, true)).toBe(0x024c303d);
  expect(() => parseSave(patch(b.slice(), b.length - 57, 13))).toThrow(/expected 12/);
  expect(() => parseSave(patch(b.slice(), b.length - 53, 36))).toThrow(/chunk 12/);
  expect(() => parseSave(patch(b.slice(), b.length - 49, 38))).toThrow(/chunk 12/);
  expect(() => parseSave(new Uint8Array(8 * 1024 * 1024 + 1))).toThrow(/size/);
  b[12] = 49;
  expect(() => parseSave(b)).toThrow(/header/);
});

it('distinguishes Repentance from the Plus upgrade', () => {
  const rep = parseSave(fixture('09R', 638, 496));
  expect(rep.edition).toBe('repentance');
  const data = derive(rep.save);
  expect(data.achievements.total).toBe(637);
  expect(itemState('ach', data).goal).toBe(637);
  expect(() => parseSave(patch(fixture('09R', 638, 496), 670, 0x01000002))).toThrow(/0x01000002 at 670/);
  expect(() => parseSave(fixture('10R', 638, 496))).toThrow(/chunk/);
  expect(() => parseSave(fixture('09R', 642, 496))).toThrow(/chunk/);
});

it('distinguishes both modes without duplicate events or counting sentinel indexes', () => {
  const old = parseSave(fixture('09R'));
  const next = parseSave(fixture('10R'));
  expect(new Set(MARK_MATRIX.flat()).size).toBe(MARK_TOTAL);
  old.save.counters[27] = 2;
  next.save.counters[27] = 3;
  next.save.counters[41] = 8;
  old.save.counters[55] = 4;
  next.save.counters[55] = 2;
  next.save.achievements[0] = next.save.challenges[0] = next.save.collectibles[0] = 1;
  const d = derive(next.save);
  expect(d.marksHard.done).toBe(2);
  expect(d.onlineMarksHard.done).toBe(1);
  expect(d.marks[0][1].online).toBe(2);
  expect(d.marks[0][1].offline).toBe(0);
  expect(collectEvents(old, next, 123)).toEqual([
    { kind: 'mark', index: 41, at: 123, level: 2, layer: 'online' },
    { kind: 'mark', index: 55, at: 123, level: 2, layer: 'offline' },
  ]);
});

it('preserves old OBS links and round-trips the online marks setting', () => {
  const old = parseOverlayParams('?set=marks&v=5&off=ach&size=16&lang=ru', 'en');
  expect(old.markLayer).toBe('offline');
  expect(old.off).toContain('ach');
  expect(old.lang).toBe('ru');
  expect(overlayQuery(old)).not.toContain('marks=offline');
  const online = normalizeOverlay({ ...old, markLayer: 'online' }, 'en');
  expect(parseOverlayParams(overlayQuery(online), 'en')).toEqual(online);
  expect(normalizeOverlay({ markLayer: 'unexpected' }, 'ru').markLayer).toBe('offline');
});

const directory = process.env.ISAAC_SAVE_TEST_DIR;
if (directory) {
  for (const name of readdirSync(directory).filter((name) => name.endsWith('.dat'))) {
    it('validates local snapshot ' + name, () => {
      const bytes = readFileSync(resolve(directory, name));
      if (name.startsWith('malformed-')) {
        expect(() => parseSave(bytes)).toThrow(/0x01000002 at 670/);
        return;
      }
      const { save, edition, version } = parseSave(bytes);
      const n = bytes.readUInt32LE(28);
      expect(version).toBe(bytes.subarray(11, 14).toString());
      expect(edition).toBe(n === 638 ? 'repentance' : 'repentance-plus');
      const derived = derive(save);
      const count = bytes.subarray(33, 32 + n).reduce((a, b) => a + b, 0);
      expect(itemState('ach', derived).value).toBe(count);
      const counter = (i: number) => bytes.readUInt32LE(44 + n + i * 4);
      const hard = MARK_MATRIX.flat().filter((i) => (counter(i) & 3) >= 2).length;
      expect(itemState('hard', derived).value).toBe(hard);
      for (const goal of derived.counterGoals) {
        expect(goal.value).toBe(counter(goal.counterIndex));
        expect(itemState('c' + goal.achievementId, derived).value).toBe(Math.min(goal.value, goal.goal));
      }
    });
  }
}
