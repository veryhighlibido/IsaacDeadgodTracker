import { kageChecksum } from './checksum';

const SAVE_HEADER = 'ISAACNGSAVE09R  ';
const RELEASE_HEADER = 'ISAACNGSAVE10R  ';
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const PLUS_COUNTS = [642, 523, 14, 733, 7, 104, 46, 27, 2, 80];
const STAGES_COUNT = 37;

export type SaveVersion = '09R' | '10R';
export type SaveErrorCode = 'header' | 'truncated' | 'chunk' | 'bestiary' | 'checksum' | 'size';

export class SaveFormatError extends Error {
  code: SaveErrorCode;
  detail?: string;
  constructor(code: SaveErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'SaveFormatError';
    this.code = code;
    this.detail = detail;
  }
}

export interface SaveData {
  achievements: Uint8Array;
  counters: Uint32Array;
  collectibles: Uint8Array;
  challenges: Uint8Array;
}

export interface ParsedSave {
  version: SaveVersion;
  save: SaveData;
  edition: Edition;
}

export type Edition = 'repentance-plus' | 'repentance' | 'afterbirth-plus' | 'unknown';

const CHUNK_KINDS: ReadonlyArray<'bool' | 'int'> = ['bool', 'int', 'int', 'bool', 'bool', 'bool', 'bool', 'int', 'int', 'bool'];
const BESTIARY_SECTION_IDS: readonly number[] = [4, 2, 3, 1];

export function editionOf(achievementCount: number): Edition {
  if (achievementCount === 642) return 'repentance-plus';
  if (achievementCount === 638) return 'repentance';
  if (achievementCount === 404) return 'afterbirth-plus';
  return 'unknown';
}

class Reader {
  private view: DataView;
  private bytes: Uint8Array;
  pos = 0;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  u32(): number {
    if (this.pos + 4 > this.bytes.length) throw new SaveFormatError('truncated', `at ${this.pos}`);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  bytesOf(n: number): Uint8Array {
    if (this.pos + n > this.bytes.length) throw new SaveFormatError('truncated', `at ${this.pos}`);
    const out = new Uint8Array(this.bytes.subarray(this.pos, this.pos + n));
    this.pos += n;
    return out;
  }
  u32Array(n: number): Uint32Array {
    if (this.pos + n * 4 > this.bytes.length) throw new SaveFormatError('truncated', `at ${this.pos}`);
    const out = new Uint32Array(n);
    for (let i = 0; i < n; i++) out[i] = this.u32();
    return out;
  }
  skip(n: number): void {
    if (this.pos + n > this.bytes.length) throw new SaveFormatError('truncated', `at ${this.pos}`);
    this.pos += n;
  }
  chunk(expected: number) {
    const id = this.u32();
    if (id !== expected) {
      const actual = '0x' + id.toString(16).padStart(8, '0');
      throw new SaveFormatError('chunk', `expected ${expected}, got ${actual} at ${this.pos - 4}`);
    }
    const size = this.u32();
    const count = this.u32();
    if (id !== 11 && (!count || count > 100000 || size !== count * (id === 1 || id === 12 ? 1 : 4))) {
      throw new SaveFormatError('chunk', `chunk ${id} size ${size}, count ${count}`);
    }
    return { size, count };
  }
}

export function parseSave(bytes: Uint8Array): ParsedSave {
  if (bytes.length > MAX_FILE_BYTES) throw new SaveFormatError('size');
  if (bytes.length < 16 + 4 + 12 * 11 + 8) throw new SaveFormatError('truncated', 'file too small');
  const header = new TextDecoder('latin1').decode(bytes.subarray(0, 16));
  if (header !== SAVE_HEADER && header !== RELEASE_HEADER) throw new SaveFormatError('header', header.replace(/[^\x20-\x7e]/g, '?'));
  const version = header === RELEASE_HEADER ? '10R' : '09R';

  const r = new Reader(bytes);
  r.pos = 16;
  r.u32();

  const chunks: Array<Uint8Array | Uint32Array> = [];

  for (let i = 0; i < CHUNK_KINDS.length; i++) {
    const { count } = r.chunk(i + 1);
    const plus = version === '10R' || chunks[0]?.length === PLUS_COUNTS[0];
    const expected = i === 9 && version === '10R' ? 81 : PLUS_COUNTS[i];
    if (plus && count !== expected) throw new SaveFormatError('chunk', `chunk ${i + 1} expected ${expected}, got ${count}`);
    if (CHUNK_KINDS[i] === 'bool') {
      const flags = r.bytesOf(count);
      if (flags.some((value) => value > 1)) throw new SaveFormatError('chunk', `invalid flag in chunk ${i + 1}`);
      chunks.push(flags);
    } else {
      chunks.push(r.u32Array(count));
    }
  }

  const { size: bestiarySizeWritten, count: bestiarySectionCount } = r.chunk(11);
  if (bestiarySectionCount !== 4 && bestiarySectionCount !== 5) {
    throw new SaveFormatError('bestiary', `section count ${bestiarySectionCount}`);
  }
  let entriesTotal = 0;
  for (const id of BESTIARY_SECTION_IDS) {
    const sid = r.u32();
    if (sid !== id) throw new SaveFormatError('bestiary', `expected section ${id}, got ${sid}`);
    const sizeWritten = r.u32();
    if (sizeWritten % 4 !== 0) throw new SaveFormatError('bestiary', `section size ${sizeWritten}`);
    const n = sizeWritten / 4;
    r.skip(n * 8);
    entriesTotal += n;
  }
  if (bestiarySizeWritten !== entriesTotal * 4) {
    throw new SaveFormatError('bestiary', `chunk size ${bestiarySizeWritten} vs entries ${entriesTotal}`);
  }

  if (version === '10R') {
    const { count } = r.chunk(12);
    if (count !== STAGES_COUNT) throw new SaveFormatError('chunk', `chunk 12 expected ${STAGES_COUNT}, got ${count}`);
    r.skip(count);
  }
  r.u32();
  const checksum = r.u32();
  if (r.pos !== bytes.length) throw new SaveFormatError('chunk', `trailing ${bytes.length - r.pos} bytes`);
  if (checksum !== kageChecksum(bytes, 16, bytes.length - 4)) throw new SaveFormatError('checksum');

  const save: SaveData = {
    achievements: chunks[0] as Uint8Array,
    counters: chunks[1] as Uint32Array,
    collectibles: chunks[3] as Uint8Array,
    challenges: chunks[6] as Uint8Array,
  };

  return { save, edition: editionOf(save.achievements.length), version };
}
