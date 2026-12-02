/**
 * Saved Bob conversations, one signed JSON file per conversation in `userData/chats/<id>.json` (user level, not tied to
 * a window or a project). Main owns the ids and every limit: the renderer only sends the texts it shows and the
 * conversation the model sees. Web-source cards are never stored (web text stays out of every store).
 */
import * as crypto from 'node:crypto';

/** Conversations kept; saving a new one beyond this is refused (`limit`) so nothing is deleted behind the user's back. */
export const MAX_SESSIONS = 200;
export const MAX_ENTRIES = 600;
export const MAX_TEXT_CHARS = 30000;
export const MAX_TITLE_CHARS = 80;
export const MAX_HISTORY_ITEMS = 40;
export const MAX_HISTORY_CHARS = 8000;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Title of the card that lists web sources; such cards carry web text and are dropped when saving. */
export const WEB_CARD_TITLE = 'Web sources';

const ID_PATTERN = /^[a-f0-9]{16}$/;
const FOLDER = 'chats';
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
const MAX_LABELS = 12;
const MAX_LABEL_CHARS = 80;
const MAX_REFS = 20;

/** The part of `userStore.ts` the store needs (a fake in tests). */
export interface ChatFileStore {
  readJson(name: string, options: { signed: boolean; maxBytes: number }): Promise<{ data: Record<string, unknown> | null; integrity: 'ok' | 'failed' | 'none' }>;
  writeJson(name: string, value: object, options: { signed: boolean; maxBytes: number }): Promise<void>;
  listNames(folder: string): Promise<string[]>;
  remove(name: string): Promise<void>;
}

/** The conversation store used by the IPC handlers. */
export interface ChatStore {
  list(): Promise<CpChatSummary[]>;
  load(id: unknown): Promise<CpChatSession | null>;
  save(raw: unknown): Promise<CpChatSaveResult>;
  remove(id: unknown): Promise<boolean>;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function text(value: unknown, max: number): string | null {
  return typeof value === 'string' ? value.slice(0, max) : null;
}

function labels(value: unknown, maxItems: number, maxChars: number): string[] {
  return Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === 'string')
        .slice(0, maxItems)
        .map((item) => item.replace(CONTROL_CHARS, ' ').slice(0, maxChars))
    : [];
}

function cleanTurn(value: unknown): CpChatEntry['turn'] | undefined {
  if (!isObject(value) || typeof value.tool !== 'string') {
    return undefined;
  }
  const turn: NonNullable<CpChatEntry['turn']> = { tool: value.tool.slice(0, 40) };
  if (typeof value.target === 'string') {
    turn.target = value.target.slice(0, 200);
  }
  if (value.mode === 'Read Mode' || value.mode === 'Edit Mode') {
    turn.mode = value.mode;
  }
  const refs = labels(value.refs, MAX_REFS, 200);
  if (refs.length > 0) {
    turn.refs = refs;
  }
  return turn;
}

function cleanEntry(value: unknown): CpChatEntry | null {
  if (!isObject(value) || (value.role !== 'user' && value.role !== 'assistant')) {
    return null;
  }
  const body = text(value.text, MAX_TEXT_CHARS);
  if (body === null || typeof value.at !== 'number' || !Number.isFinite(value.at)) {
    return null;
  }
  const title = text(value.title, 120);
  if (title === WEB_CARD_TITLE) {
    return null;
  }
  const entry: CpChatEntry = { role: value.role, at: Math.max(0, Math.round(value.at)), text: body, clicked: labels(value.clicked, MAX_LABELS, MAX_LABEL_CHARS) };
  if (title !== null && title !== '') {
    entry.title = title;
  }
  const buttons = labels(value.buttons, MAX_LABELS, MAX_LABEL_CHARS);
  if (buttons.length > 0) {
    entry.buttons = buttons;
  }
  if (value.rating === 'helpful' || value.rating === 'not helpful') {
    entry.rating = value.rating;
  }
  const turn = cleanTurn(value.turn);
  if (turn) {
    entry.turn = turn;
  }
  return entry;
}

function cleanLog(value: unknown): CpChatEntry[] | null {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) {
    return null;
  }
  const log: CpChatEntry[] = [];
  for (const item of value) {
    const entry = cleanEntry(item);
    if (entry) {
      log.push(entry);
    } else if (!(isObject(item) && item.title === WEB_CARD_TITLE)) {
      return null;
    }
  }
  return log;
}

function cleanHistory(value: unknown): CpChatMemory[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const history: CpChatMemory[] = [];
  for (const item of value.slice(-MAX_HISTORY_ITEMS)) {
    if (!isObject(item) || (item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') {
      return null;
    }
    history.push({ role: item.role, content: item.content.slice(0, MAX_HISTORY_CHARS) });
  }
  return history;
}

/** The title shown in the list: the cleaned given one, else the start of the first question. */
export function titleFor(raw: unknown, log: readonly CpChatEntry[]): string {
  const given = typeof raw === 'string' ? raw.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS) : '';
  if (given !== '') {
    return given;
  }
  const first = log.find((entry) => entry.role === 'user' && entry.text.trim() !== '');
  return first ? first.text.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS) : 'New chat';
}

/**
 * Validates what the renderer sends. Anything unexpected makes the whole conversation invalid; fields are cut to their
 * limits; web-source cards are dropped.
 * @param raw Value received over IPC.
 * @returns The clean input, or null.
 */
export function sanitizeInput(raw: unknown): { id: string | null; title: string; createdAt: number | null; log: CpChatEntry[]; history: CpChatMemory[] } | null {
  if (!isObject(raw)) {
    return null;
  }
  if (raw.id !== undefined && (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id))) {
    return null;
  }
  const log = cleanLog(raw.log);
  const history = cleanHistory(raw.history);
  if (!log || !history) {
    return null;
  }
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt > 0 ? Math.round(raw.createdAt) : null;
  return { id: typeof raw.id === 'string' ? raw.id : null, title: titleFor(raw.title, log), createdAt, log, history };
}

/** Rebuilds a stored file as a session, or null when it is not one (the signature is checked by the caller). */
export function parseStored(data: Record<string, unknown> | null, id: string): CpChatSession | null {
  if (!data || data.id !== id || typeof data.updatedAt !== 'number' || typeof data.createdAt !== 'number') {
    return null;
  }
  const log = cleanLog(data.log);
  const history = cleanHistory(data.history);
  if (!log || !history) {
    return null;
  }
  return { id, title: titleFor(data.title, log), createdAt: data.createdAt, updatedAt: data.updatedAt, log, history };
}

const fileOf = (id: string): string => `${FOLDER}/${id}.json`;
const idOfName = (name: string): string | null => {
  const id = name.slice(0, -'.json'.length);
  return ID_PATTERN.test(id) ? id : null;
};

/**
 * Creates the store.
 * @param files The userStore functions.
 * @param now Clock (replaced in tests).
 * @returns list / load / save / remove.
 */
export function createChatStore(files: ChatFileStore, now: () => number = Date.now): ChatStore {
  const options = { signed: true, maxBytes: MAX_FILE_BYTES };

  async function load(id: unknown): Promise<CpChatSession | null> {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      return null;
    }
    const stored = await files.readJson(fileOf(id), options);
    return stored.integrity === 'ok' ? parseStored(stored.data, id) : null;
  }

  async function list(): Promise<CpChatSummary[]> {
    const ids = (await files.listNames(FOLDER)).map(idOfName).filter((id): id is string => id !== null);
    const sessions = await Promise.all(ids.map((id) => load(id).catch(() => null)));
    return sessions
      .filter((session): session is CpChatSession => session !== null)
      .map((session) => ({ id: session.id, title: session.title, updatedAt: session.updatedAt, messages: session.log.filter((entry) => entry.title === undefined).length }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async function save(raw: unknown): Promise<CpChatSaveResult> {
    const input = sanitizeInput(raw);
    if (!input) {
      return { ok: false, code: 'invalid' };
    }
    try {
      const existing = (await files.listNames(FOLDER)).map(idOfName).filter((id): id is string => id !== null);
      const id = input.id ?? crypto.randomBytes(8).toString('hex');
      if (!existing.includes(id) && existing.length >= MAX_SESSIONS) {
        return { ok: false, code: 'limit' };
      }
      const updatedAt = now();
      const previous = existing.includes(id) ? await load(id) : null;
      const createdAt = previous ? previous.createdAt : (input.createdAt ?? updatedAt);
      await files.writeJson(fileOf(id), { id, title: input.title, createdAt, updatedAt, log: input.log, history: input.history }, options);
      return { ok: true, id, updatedAt };
    } catch {
      return { ok: false, code: 'io' };
    }
  }

  async function remove(id: unknown): Promise<boolean> {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      return false;
    }
    try {
      await files.remove(fileOf(id));
      return true;
    } catch {
      return false;
    }
  }

  return { list, load, save, remove };
}
