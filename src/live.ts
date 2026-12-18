import { useSyncExternalStore } from 'react';

import { WS_URL, type CloseAction, type SaveStatus } from './api';
import { countTrue, decodeMark, diffSaves, MARK_LAYERS, type MarkLayer, type MarkLevel } from './core/domain';
import { parseSave, type ParsedSave } from './core/format';
import { currentLang, describeSaveError, strings } from './i18n';

export type Connection = 'connecting' | 'online' | 'offline';

export interface SaveFrame {
  path: string;
  size: number;
  mtime: number | null;
  hash: string;
  readAt: number;
}

export interface UnlockEvent {
  kind: 'achievement' | 'challenge' | 'mark' | 'item';
  index: number;
  at: number;
  layer?: MarkLayer;
  level?: MarkLevel;
}

export interface Prefs {
  active: string | null;
  overlay: unknown;
  presets: Record<string, unknown>;
  closeAction: CloseAction | null;
}

export interface LiveState {
  connection: Connection;
  prefs: Prefs | null;
  status: SaveStatus | null;
  parsed: ParsedSave | null;
  frame: SaveFrame | null;
  parseError: string | null;
  events: UnlockEvent[];
  regression: { at: number; before: number; after: number } | null;
}

const EMPTY: LiveState = {
  connection: 'connecting',
  prefs: null,
  status: null,
  parsed: null,
  frame: null,
  parseError: null,
  events: [],
  regression: null,
};

let state: LiveState = EMPTY;
const listeners = new Set<() => void>();
const prefsListeners = new Set<(prefs: Prefs) => void>();

export function onPrefs(listener: (prefs: Prefs) => void): () => void {
  prefsListeners.add(listener);
  return () => {
    prefsListeners.delete(listener);
  };
}

function emit(next: Partial<LiveState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function decodeFrame(buffer: ArrayBuffer): { frame: SaveFrame; bytes: Uint8Array } {
  const view = new DataView(buffer);
  const headerLength = view.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength))) as SaveFrame & { type: string };
  if (
    header.type !== 'save' || typeof header.path !== 'string' || typeof header.hash !== 'string' ||
    !Number.isSafeInteger(header.readAt) || header.size !== buffer.byteLength - 4 - headerLength
  ) throw new Error('Invalid save frame');
  return { frame: header, bytes: new Uint8Array(buffer, 4 + headerLength) };
}

export function collectEvents(previous: ParsedSave, next: ParsedSave, at: number): UnlockEvent[] {
  const out: UnlockEvent[] = [];
  for (const change of diffSaves(previous.save, next.save)) {
    if (change.kind === 'mark') {
      const before = decodeMark(change.before);
      const after = decodeMark(change.after);
      for (const layer of MARK_LAYERS) {
        if (after[layer] > before[layer]) out.push({ kind: 'mark', index: change.index, at, layer, level: after[layer] });
      }
      continue;
    }
    if (change.after <= change.before) continue;
    if (change.kind === 'achievement') out.push({ kind: 'achievement', index: change.index, at });
    else if (change.kind === 'challenge') out.push({ kind: 'challenge', index: change.index, at });
    else if (change.kind === 'collectible') out.push({ kind: 'item', index: change.index, at });
  }
  return out;
}

const seenFrames = new Set<string>();

const EMPTY_SAVE = { parsed: null, frame: null, parseError: null, events: [], regression: null };

function applyStatus(status: SaveStatus) {
  if (status.path !== (state.status?.path ?? state.frame?.path)) {
    seenFrames.clear();
    emit({ ...EMPTY_SAVE, status });
  } else {
    emit({ status });
  }
}

function applySave(buffer: ArrayBuffer) {
  let decoded: { frame: SaveFrame; bytes: Uint8Array };
  try {
    decoded = decodeFrame(buffer);
  } catch {
    emit({ parseError: strings(currentLang()).packetError });
    return;
  }
  if (state.status && state.status.path !== decoded.frame.path) return;
  const key = `${decoded.frame.path}:${decoded.frame.hash}:${decoded.frame.readAt}`;
  if (seenFrames.has(key)) return;
  seenFrames.add(key);
  if (seenFrames.size > 120) seenFrames.delete(seenFrames.values().next().value!);
  try {
    const parsed = parseSave(decoded.bytes);
    if (parsed.edition !== 'repentance' && parsed.edition !== 'repentance-plus') {
      emit({ ...EMPTY_SAVE, parseError: strings(currentLang()).unsupportedSave });
      return;
    }
    const sameTarget = state.frame?.path === decoded.frame.path && state.parsed?.edition === parsed.edition;
    const previous = sameTarget ? state.parsed : null;
    let events = sameTarget ? state.events : [];
    let regression = sameTarget ? state.regression : null;
    if (previous && previous.save.achievements.length === parsed.save.achievements.length) {
      const fresh = collectEvents(previous, parsed, decoded.frame.readAt);
      if (fresh.length) events = [...fresh, ...events].slice(0, 200);
      const before = countTrue(previous.save.achievements);
      const after = countTrue(parsed.save.achievements);
      if (after < before) regression = { at: decoded.frame.readAt, before, after };
    }
    emit({ parsed, frame: decoded.frame, parseError: null, events, regression });
  } catch (error) {
    const parseError = describeSaveError(error, strings(currentLang()));
    emit(state.frame?.path === decoded.frame.path ? { parseError } : { ...EMPTY_SAVE, parseError });
  }
}

let socket: WebSocket | null = null;
let retry = 0;
let reconnectTimer: number | undefined;

function connect() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  emit({ connection: state.parsed ? state.connection : 'connecting' });
  const ws = new WebSocket(WS_URL);
  ws.binaryType = 'arraybuffer';
  socket = ws;

  ws.onopen = () => {
    retry = 0;
    emit({ connection: 'online' });
  };
  ws.onmessage = (event) => {
    if (typeof event.data === 'string') {
      try {
        const message = JSON.parse(event.data) as { type: string; status?: SaveStatus } & Partial<Prefs>;
        if (message.type === 'status' && message.status) applyStatus(message.status);
        if (message.type === 'prefs') {
          const prefs: Prefs = {
            active: message.active ?? null,
            overlay: message.overlay ?? null,
            presets: message.presets && typeof message.presets === 'object' ? message.presets : {},
            closeAction: message.closeAction ?? null,
          };
          emit({ prefs });
          for (const listener of prefsListeners) listener(prefs);
        }
      } catch {
        emit({ parseError: strings(currentLang()).packetError });
      }
      return;
    }
    applySave(event.data as ArrayBuffer);
  };
  ws.onclose = () => {
    socket = null;
    emit({ connection: 'offline' });
    scheduleReconnect();
  };
  ws.onerror = () => ws.close();
}

function scheduleReconnect() {
  if (reconnectTimer !== undefined) return;
  const delay = Math.min(500 * 2 ** retry, 5000);
  retry += 1;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = undefined;
    connect();
  }, delay);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) connect();
  return () => {
    listeners.delete(listener);
  };
}

export function useLive(): LiveState {
  return useSyncExternalStore(subscribe, () => state);
}

export function clearRegression() {
  emit({ regression: null });
}
