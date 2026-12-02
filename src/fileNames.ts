/*
 * Pure helpers for file names and path relations used by the file operations (no disk access, no Electron):
 * the name rules shared by create/rename, the " copy" name generator and the "inside itself" check.
 */
import path from 'path';

/** Longest file or folder name accepted. */
export const MAX_NAME_CHARS = 255;

const INVALID_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;

/** Why a name is unusable: its length, a dot/blank/edge-space name, or a forbidden character. Null when it is fine. */
export type NameProblem = 'length' | 'edge' | 'chars';

/** Checks the portable part of the name rules (the Windows device/ADS/trailing-dot rules live in fileAccess). */
export function nameProblem(name: unknown): NameProblem | null {
  if (typeof name !== 'string' || name === '' || name.length > MAX_NAME_CHARS) {
    return 'length';
  }
  if (name === '.' || name === '..' || name !== name.trim()) {
    return 'edge';
  }
  return INVALID_NAME_CHARS.test(name) ? 'chars' : null;
}

/**
 * Name of a copy: attempt 1 is "a copy.txt", attempt 2 "a copy 2.txt", and so on. A folder name or a name without
 * an extension (also a dotfile) just gets the suffix appended.
 */
export function copyName(name: string, attempt: number, isDirectory: boolean): string {
  const suffix = attempt <= 1 ? ' copy' : ` copy ${attempt}`;
  const ext = isDirectory ? '' : path.extname(name);
  return `${name.slice(0, name.length - ext.length)}${suffix}${ext}`;
}

/** True when `child` is `parent` itself or lies below it (case-insensitive on Windows and macOS). Pure path math. */
export function isSameOrInside(parent: string, child: string): boolean {
  const fold = (p: string): string => (process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p);
  const relative = path.relative(fold(path.resolve(parent)), fold(path.resolve(child)));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
