// The game bumps the two version digits in the magic on every save format
// change (ISAACNGSAVE09R -> ISAACNGSAVE10R), so accept any version and let the
// strict chunk walk below reject a layout we do not understand.
const SAVE_HEADER_PREFIX = 'ISAACNGSAVE';
const SAVE_HEADER_SUFFIX = 'R  ';
const TRAILER_SIZE = 8;
const MAX_TRAILING_CHUNKS = 8;

export type SaveErrorCode = 'header' | 'truncated' | 'chunk' | 'bestiary';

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
  save: SaveData;
  edition: Edition;
}

export type Edition = 'repentance-plus' | 'repentance' | 'afterbirth-plus' | 'unknown';

export function isSaveHeader(header: string): boolean {
  return (
    header.length === 16 &&
    header.startsWith(SAVE_HEADER_PREFIX) &&
    /^\d{2}$/.test(header.slice(11, 13)) &&
    header.slice(13) === SAVE_HEADER_SUFFIX
  );
}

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
    const out = this.bytes.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  u32Array(n: number): Uint32Array {
    const out = new Uint32Array(n);
    for (let i = 0; i < n; i++) out[i] = this.u32();
    return out;
  }
  skip(n: number): void {
    if (this.pos + n > this.bytes.length) throw new SaveFormatError('truncated', `at ${this.pos}`);
    this.pos += n;
  }
}

// Saves since format 10 append further chunks after the bestiary, each written
// as id, size, count and then `count` or `size` bytes of payload. Their
// contents are of no use here, so walk them until the 8 byte trailer is the
// only thing left. Landing exactly on the trailer is what proves the walk was
// right; anything else stays an error.
function findTrailerStart(bytes: Uint8Array, view: DataView, start: number): number | null {
  const end = bytes.length - TRAILER_SIZE;
  const walk = (pos: number, depth: number): number | null => {
    if (depth > MAX_TRAILING_CHUNKS) return null;
    if (pos === end) return pos;
    if (pos > end || end - pos < 12) return null;
    const id = view.getUint32(pos, true);
    const size = view.getUint32(pos + 4, true);
    const count = view.getUint32(pos + 8, true);
    if (id < 12 || count <= 0 || count > 100000 || size <= 0 || size > 400000) return null;
    for (const dataLength of new Set([count, size])) {
      const next = pos + 12 + dataLength;
      if (next <= end) {
        const found = walk(next, depth + 1);
        if (found !== null) return found;
      }
    }
    return null;
  };
  return walk(start, 0);
}

export function parseSave(bytes: Uint8Array): ParsedSave {
  if (bytes.length < 16 + 4 + 12 * 11 + 8) throw new SaveFormatError('truncated', 'file too small');
  const header = new TextDecoder('latin1').decode(bytes.subarray(0, 16));
  if (!isSaveHeader(header)) throw new SaveFormatError('header', header.replace(/[^\x20-\x7e]/g, '?'));

  const r = new Reader(bytes);
  r.pos = 16;
  r.u32();

  const chunks: Array<Uint8Array | Uint32Array> = [];

  for (let i = 0; i < 10; i++) {
    const id = r.u32();
    if (id !== i + 1) throw new SaveFormatError('chunk', `expected chunk ${i + 1}, got ${id}`);
    r.u32();
    const count = r.u32();
    if (count <= 0 || count > 100000) throw new SaveFormatError('chunk', `chunk ${id} count ${count}`);
    chunks.push(CHUNK_KINDS[i] === 'bool' ? r.bytesOf(count) : r.u32Array(count));
  }

  const bestiaryId = r.u32();
  if (bestiaryId !== 11) throw new SaveFormatError('chunk', `expected chunk 11, got ${bestiaryId}`);
  const bestiarySizeWritten = r.u32();
  const bestiarySectionCount = r.u32();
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

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const trailerStart = findTrailerStart(bytes, view, r.pos);
  if (trailerStart === null) {
    throw new SaveFormatError('chunk', `trailing ${bytes.length - r.pos} bytes`);
  }
  r.pos = trailerStart;

  r.u32();
  r.u32();
  if (r.pos !== bytes.length) throw new SaveFormatError('chunk', `trailing ${bytes.length - r.pos} bytes`);

  const save: SaveData = {
    achievements: chunks[0] as Uint8Array,
    counters: chunks[1] as Uint32Array,
    collectibles: chunks[3] as Uint8Array,
    challenges: chunks[6] as Uint8Array,
  };

  return { save, edition: editionOf(save.achievements.length) };
}
