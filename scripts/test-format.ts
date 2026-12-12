/// <reference types="node" />

// Regression tests for the save parser, run against the real save files and
// against synthetic files that mimic the format-10 layout.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { parseSave, isSaveHeader, SaveFormatError } from '../src/core/format.ts';

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed++;
}

function u32(n: number): number[] {
  return [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
}

// A minimal but structurally valid save: 10 chunks, a bestiary and a trailer.
function buildSave(header: string, trailing: number[][] = []): Uint8Array {
  const out: number[] = [];
  for (const c of header) out.push(c.charCodeAt(0));
  out.push(...u32(0));
  const kinds = ['bool', 'int', 'int', 'bool', 'bool', 'bool', 'bool', 'int', 'int', 'bool'];
  const counts = [642, 523, 14, 733, 7, 104, 46, 27, 2, 81];
  for (let i = 0; i < 10; i++) {
    out.push(...u32(i + 1));
    out.push(...u32(counts[i] * (kinds[i] === 'bool' ? 4 : 4)));
    out.push(...u32(counts[i]));
    for (let k = 0; k < counts[i] * (kinds[i] === 'bool' ? 1 : 4); k++) out.push(k & 0xff);
  }
  // Bestiary: id 11, size, section count, then four empty sections.
  out.push(...u32(11), ...u32(0), ...u32(4));
  for (const id of [4, 2, 3, 1]) out.push(...u32(id), ...u32(0));
  for (const chunk of trailing) for (const byte of chunk) out.push(byte);
  out.push(...u32(12), ...u32(37));
  return Uint8Array.from(out);
}

// --- header family -------------------------------------------------------
check('accepts format 09', isSaveHeader('ISAACNGSAVE09R  '));
check('accepts format 10', isSaveHeader('ISAACNGSAVE10R  '));
check('accepts format 11', isSaveHeader('ISAACNGSAVE11R  '));
check('rejects game state', !isSaveHeader('ISAACNG_GSR0169\u0000'));
check('rejects one-digit version', !isSaveHeader('ISAACNGSAVE9R   '));
check('rejects wrong suffix', !isSaveHeader('ISAACNGSAVE09X  '));

// --- synthetic saves -----------------------------------------------------
const plain = parseSave(buildSave('ISAACNGSAVE09R  '));
check('parses a format 09 save', plain.save.achievements.length === 642 && plain.edition === 'repentance-plus');

// The extra chunk the game appends since format 10: id 12, size 37, count 37,
// followed by 37 bytes.
const extra: number[] = [...u32(12), ...u32(37), ...u32(37)];
for (let i = 0; i < 37; i++) extra.push(0);
const v10 = parseSave(buildSave('ISAACNGSAVE10R  ', [extra]));
check('parses a format 10 save with a trailing chunk', v10.save.achievements.length === 642);
check(
  'format 10 payload matches format 09',
  v10.save.counters.length === plain.save.counters.length && v10.save.collectibles.length === plain.save.collectibles.length,
);

// Two trailing chunks must also walk cleanly to the trailer.
const twice = [...extra, ...u32(13), ...u32(4), ...u32(4), 1, 2, 3, 4];
try {
  parseSave(buildSave('ISAACNGSAVE10R  ', [twice]));
  check('walks two trailing chunks', true);
} catch (error) {
  check('walks two trailing chunks', false, String(error));
}

// A payload that does not land on the trailer must still be refused.
try {
  parseSave(buildSave('ISAACNGSAVE10R  ', [[...u32(12), ...u32(9), ...u32(9), 1, 2, 3]]));
  check('refuses a truncated trailing chunk', false, 'accepted a broken save');
} catch (error) {
  check('refuses a truncated trailing chunk', error instanceof SaveFormatError, (error as Error).message);
}

// --- the real save files -------------------------------------------------
const dir = process.argv[2];
if (dir === undefined) {
  console.log('Real saves skipped. Pass a directory with npm run check:saves -- <directory>.');
} else {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => /persistentgamedata[1-3]\.dat$/i.test(name)).sort();
  } catch (error) {
    console.error(`Cannot read save directory: ${(error as Error).message}`);
    process.exit(1);
  }
  if (!names.length) check(`No persistent saves found in ${dir}`, false);
  for (const name of names) {
    try {
      const parsed = parseSave(new Uint8Array(readFileSync(join(dir, name))));
      check(`parses ${name}`, parsed.save.achievements.length > 0, parsed.edition);
    } catch (error) {
      check(`parses ${name}`, false, (error as Error).message);
    }
  }
  console.log(`Real saves checked: ${names.length}`);
}

console.log(failed === 0 ? '\nAll parser checks passed.' : `\n${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
