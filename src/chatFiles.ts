/*
 * File operations of the chat assistant and the Explorer (create, rename, move, new folder, move to the trash; copy and
 * move of whole entries are in fileTransfer.ts and reuse the helpers exported here). Main owns the trust:
 * every path is resolved and checked by fileAccess (allow-list, no UNC, no alternate data streams, no reserved device
 * names), create, move and new folders are limited to the opened folder, nothing is ever overwritten, and a delete only happens after a native
 * Yes/No box that main shows (the `confirmTrash` callback). Every operation is checked against the allow-list of
 * the window that asked (`access`), so "the opened folder" is always that window's folder.
 * Failures are returned as `{ok:false, code, message}` with text the user can read; nothing about the file content is logged.
 */
import fs from 'fs/promises';
import path from 'path';
import { errorCode, isErrnoCode } from './errorUtils';
import * as fileAccess from './fileAccess';
import { nameProblem } from './fileNames';
import type { AccessScope } from './fileAccess';

/** Hooks main supplies for the parts that need Electron (dialog and trash). */
export interface ChatFilesHooks {
  /** Shows the native Yes/No box; true when the user confirmed. */
  confirmTrash(name: string, folder: string): Promise<boolean>;
  /** Moves a file to the OS trash (`shell.trashItem`). */
  trashItem(realPath: string): Promise<void>;
}

const MAX_CONTENT_BYTES = 5 * 1024 * 1024;

/** Extensions the assistant may not create or rename a file to: they run or launch something when opened. */
const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.dll', '.com', '.scr', '.msi', '.pif', '.cpl', '.hta', '.msc', '.scf',
  '.bat', '.cmd', '.ps1', '.psm1', '.vbs', '.vbe', '.wsf', '.wsh', '.reg',
  '.lnk', '.url', '.desktop', '.app',
]);
/** Files in `.vscode` that make the editor run commands. */
const BLOCKED_VSCODE_FILES = new Set(['tasks.json', 'launch.json', 'settings.json']);

/** A refusal with a code and a message that is shown to the user as is. */
class FileOpError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function refuse(code: string, message: string): never {
  throw new FileOpError(code, message);
}

/** Turns a caught value into a user-presentable failure. */
export function toFailure(error: unknown): CpFileOpFailure {
  if (error instanceof FileOpError) {
    return { ok: false, code: error.code, message: error.message };
  }
  const message = error instanceof Error ? error.message : '';
  if (message.startsWith('Access to this path')) {
    return { ok: false, code: 'outsideFolder', message: 'That file is outside the opened folder.' };
  }
  if (isErrnoCode(error, 'ENOENT')) {
    return { ok: false, code: 'notFound', message: 'The file or its folder does not exist.' };
  }
  if (isErrnoCode(error, 'EACCES') || isErrnoCode(error, 'EPERM')) {
    return { ok: false, code: 'denied', message: 'The system did not allow this change.' };
  }
  if (error instanceof Error && errorCode(error) === undefined && /path|device|stream|dot|space/i.test(message)) {
    return { ok: false, code: 'invalid', message };
  }
  return { ok: false, code: 'io', message: 'The file operation failed.' };
}

/** Runs an operation and converts any thrown value into a failure result. */
export async function guarded<T extends object>(operation: () => Promise<T>): Promise<({ ok: true } & T) | CpFileOpFailure> {
  try {
    return { ok: true, ...(await operation()) };
  } catch (error) {
    return toFailure(error);
  }
}

/**
 * Throws unless `name` is a bare, portable file or folder name (no separators, ADS, reserved device name, trailing
 * dot or space). `what` only changes the wording of the refusal.
 */
export function assertValidName(name: unknown, what: 'file' | 'folder' = 'file'): asserts name is string {
  const problem = nameProblem(name);
  if (problem === 'length') {
    refuse('invalidName', `Enter a ${what} name of 1 to 255 characters.`);
  }
  if (problem === 'edge') {
    refuse('invalidName', `The ${what} name cannot be "." or "..", or start or end with a space.`);
  }
  if (problem === 'chars') {
    refuse('invalidName', `The ${what} name cannot contain / \\ : * ? " < > | or control characters.`);
  }
  try {
    fileAccess.assertWindowsSafe(`/${name}`);
  } catch (error) {
    refuse('invalidName', error instanceof Error ? error.message : `This ${what} name is not supported.`);
  }
}

/** The window's opened folder; refuses when none is open. */
export function requireRoot(access: AccessScope, action: string): string {
  const root = access.getApprovedRoot();
  if (root === null) {
    return refuse('noFolder', `Open a folder first, then the assistant can ${action}.`);
  }
  return root;
}

/** True when `target` is the opened folder itself or lies inside it. */
export const isRootOrInside = (root: string, target: string): boolean =>
  path.relative(root, target) === '' || fileAccess.isInside(root, target);

/**
 * Real path of an existing folder inside the opened folder (the opened folder itself counts).
 * @param access The window's allow-list.
 * @param dirPath Renderer-supplied absolute folder path.
 * @param root The opened folder.
 * @param missing Refusal message when the folder does not exist.
 */
export async function resolveFolderInRoot(access: AccessScope, dirPath: unknown, root: string, missing: string): Promise<string> {
  const real = await access.resolveAllowed(dirPath);
  if (!isRootOrInside(root, real)) {
    refuse('outsideFolder', 'That folder is outside the opened folder.');
  }
  try {
    if (!(await fs.stat(real)).isDirectory()) {
      refuse('notFolder', 'That path is a file, not a folder.');
    }
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      refuse('noParent', missing);
    }
    throw error;
  }
  return real;
}

/**
 * Throws unless the new file may be created at `target`: no executable/launcher extension and no tool-config location
 * that runs code later (git hooks and config, editor tasks/launch/settings, IDE run configurations, husky hooks).
 */
function assertSafeTarget(access: AccessScope, target: string): void {
  const ext = path.extname(target).toLowerCase();
  if (BLOCKED_EXTENSIONS.has(ext)) {
    refuse('blockedName', `Files of type "${ext}" can be run by the system, so the assistant cannot create them.`);
  }
  const root = access.getApprovedRoot();
  const location = root !== null && fileAccess.isInside(root, target) ? path.relative(root, target) : target;
  const segments = location.split(/[\\/]/).map((segment) => segment.toLowerCase());
  const name = segments.at(-1) ?? '';
  const folders = segments.slice(0, -1);
  const blocked =
    segments.includes('.git') ||
    segments.includes('.husky') ||
    (folders.includes('.vscode') && BLOCKED_VSCODE_FILES.has(name)) ||
    (folders.includes('.idea') && (folders.includes('runconfigurations') || name === 'workspace.xml'));
  if (blocked) {
    refuse('blockedName', 'The assistant cannot create or rename files in tool configuration locations such as .git or .vscode.');
  }
}

/** True when something exists at the path (a dangling symlink counts). */
export async function exists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      return false;
    }
    throw error;
  }
}

/**
 * Moves a file without ever replacing the target: a hard link fails with EEXIST if anything is there, then the
 * old name is removed. Where the filesystem has no hard links the plain rename is used after the exists check.
 */
export async function renameNoReplace(from: string, to: string, displayName: string): Promise<void> {
  try {
    await fs.link(from, to);
  } catch (error) {
    if (isErrnoCode(error, 'EEXIST')) {
      refuse('exists', `A file named "${displayName}" already exists.`);
    }
    if (isErrnoCode(error, 'EPERM') || isErrnoCode(error, 'ENOSYS') || isErrnoCode(error, 'ENOTSUP') || isErrnoCode(error, 'EXDEV')) {
      await fs.rename(from, to);
      return;
    }
    throw error;
  }
  await fs.unlink(from);
}

/**
 * Real path of an existing file or folder the user may access. The opened folder itself and symbolic links or
 * junctions are refused (a link would resolve to, and change, its target).
 */
export async function resolveExistingEntry(access: AccessScope, entryPath: unknown): Promise<{ real: string; isDirectory: boolean }> {
  const real = await access.resolveAllowed(entryPath);
  const root = access.getApprovedRoot();
  if (root !== null && path.normalize(real) === path.normalize(root)) {
    refuse('isRoot', 'The opened folder itself cannot be changed.');
  }
  if (typeof entryPath === 'string' && (await fs.lstat(path.resolve(entryPath))).isSymbolicLink()) {
    refuse('link', 'Links and junctions cannot be changed here.');
  }
  const stat = await fs.stat(real);
  if (!stat.isFile() && !stat.isDirectory()) {
    refuse('notFile', 'Only files and folders can be changed.');
  }
  return { real, isDirectory: stat.isDirectory() };
}

/** Real path of an existing regular file the user may access. */
async function resolveExistingFile(access: AccessScope, filePath: unknown): Promise<string> {
  const { real, isDirectory } = await resolveExistingEntry(access, filePath);
  if (isDirectory) {
    refuse('notFile', 'Only files can be changed, not folders.');
  }
  return real;
}

/**
 * Creates a new file inside the opened folder. The file must not exist and its folder must.
 * @param access The allow-list of the window that asked.
 * @param filePath Absolute path of the new file.
 * @param content Text to write (UTF-8, at most 5 MB).
 * @returns The real path of the new file, which is approved afterwards.
 */
export function createFile(access: AccessScope, filePath: unknown, content: unknown, userInitiated = false): Promise<CpFileOpResult<{ path: string }>> {
  return guarded(async () => {
    if (typeof content !== 'string') {
      refuse('invalid', 'The file content must be text.');
    }
    const buffer = Buffer.from(content, 'utf8');
    if (buffer.length > MAX_CONTENT_BYTES) {
      refuse('tooLarge', 'The new file would be larger than 5 MB.');
    }
    const root = access.getApprovedRoot();
    if (root === null) {
      refuse('noFolder', 'Open a folder first, then the assistant can create files in it.');
    }
    const real = await access.resolveAllowed(filePath);
    if (!fileAccess.isInside(root, real)) {
      refuse('outsideFolder', 'New files can only be created inside the opened folder.');
    }
    assertValidName(path.basename(real));
    if (!userInitiated) {
      assertSafeTarget(access, real);
    }
    try {
      if (!(await fs.stat(path.dirname(real))).isDirectory()) {
        refuse('noParent', 'The folder for the new file does not exist.');
      }
    } catch (error) {
      if (isErrnoCode(error, 'ENOENT')) {
        refuse('noParent', 'The folder for the new file does not exist.');
      }
      throw error;
    }
    try {
      await fileAccess.writeAtomic(real, buffer, { exclusive: true });
    } catch (error) {
      if (isErrnoCode(error, 'EEXIST')) {
        refuse('exists', `A file named "${path.basename(real)}" already exists.`);
      }
      throw error;
    }
    await access.approveFile(real);
    return { path: real };
  });
}

/**
 * Creates a new, empty file named `name` in a folder inside the opened folder (Explorer "New File").
 * @param access The allow-list of the window that asked.
 * @param parentDir Absolute path of the folder (the opened folder or a folder inside it).
 * @param name Bare file name.
 * @returns The real path of the new file, which is approved afterwards.
 */
export function newFile(access: AccessScope, parentDir: unknown, name: unknown): Promise<CpFileOpResult<{ path: string }>> {
  return guarded(async () => {
    assertValidName(name);
    const root = requireRoot(access, 'create files in it');
    const parent = await resolveFolderInRoot(access, parentDir, root, 'The folder for the new file does not exist.');
    const created = await createFile(access, path.join(parent, name), '', true);
    if (!created.ok) {
      throw new FileOpError(created.code, created.message);
    }
    return { path: created.path };
  });
}

/**
 * Renames a file or folder inside its folder. The target must not exist (only a change of letter case is allowed on
 * the same entry); approvals under the old path are withdrawn.
 * @param access The allow-list of the window that asked.
 * @param entryPath Absolute path of the existing file or folder.
 * @param newName Bare new name.
 * @returns The real path of the renamed entry (inside the opened folder, or approved when it is a file).
 */
export function renameFile(access: AccessScope, entryPath: unknown, newName: unknown, userInitiated = false): Promise<CpFileOpResult<{ path: string }>> {
  return guarded(async () => {
    assertValidName(newName);
    const { real, isDirectory } = await resolveExistingEntry(access, entryPath);
    const target = path.join(path.dirname(real), newName);
    if (target === real) {
      refuse('unchanged', 'It already has this name.');
    }
    if (!userInitiated) {
      assertSafeTarget(access, target);
    }
    const sameEntry = (await exists(target)) && (await fileAccess.isSameFile(real, target));
    if (!sameEntry && (await exists(target))) {
      refuse('exists', `A file or folder named "${newName}" already exists.`);
    }
    if (sameEntry) {
      await fs.rename(real, target);
    } else {
      await renameNoReplace(real, target, newName);
    }
    if (isDirectory) {
      access.revokeUnder(real);
    } else {
      access.revokeFile(real);
      await access.approveFile(target);
    }
    return { path: target };
  });
}

/**
 * Moves a file into another folder inside the opened folder, keeping its name. The destination folder must exist and
 * nothing may be at the target path; like a rename, the old path loses its approval and the new one gets it.
 * @param access The allow-list of the window that asked.
 * @param filePath Absolute path of the existing file (inside the opened folder).
 * @param destDir Absolute path of the destination folder (the opened folder or a folder inside it).
 * @returns The real path of the moved file, which is approved afterwards.
 */
export function moveFile(access: AccessScope, filePath: unknown, destDir: unknown): Promise<CpFileOpResult<{ path: string }>> {
  return guarded(async () => {
    const root = requireRoot(access, 'move files in it');
    const real = await resolveExistingFile(access, filePath);
    if (!fileAccess.isInside(root, real)) {
      refuse('outsideFolder', 'Only files inside the opened folder can be moved.');
    }
    const folder = await resolveFolderInRoot(access, destDir, root, 'The destination folder does not exist.');
    const name = path.basename(real);
    const target = path.join(folder, name);
    if (path.relative(path.dirname(real), folder) === '') {
      refuse('unchanged', 'The file is already in this folder.');
    }
    assertSafeTarget(access, target);
    if (await exists(target)) {
      refuse('exists', `A file named "${name}" already exists in that folder.`);
    }
    await renameNoReplace(real, target, name);
    access.revokeFile(real);
    await access.approveFile(target);
    return { path: target };
  });
}

/**
 * Creates the folder the user named in a native save dialog and makes it the opened folder (File > New Folder while no
 * folder is open). The path comes from main's own dialog, never from the renderer.
 * @param access The allow-list of the window that asked.
 * @param fullPath Absolute path chosen in the dialog; its parent must exist and nothing may be at the path.
 * @returns The real path of the new folder, now the window's opened folder.
 */
export function createFolderAt(access: AccessScope, fullPath: string): Promise<CpFileOpResult<{ path: string }>> {
  return guarded(async () => {
    if (!fileAccess.isUsablePath(fullPath)) {
      refuse('invalidName', 'This location cannot be used.');
    }
    assertValidName(path.basename(fullPath), 'folder');
    try {
      await fs.mkdir(fullPath);
    } catch (error) {
      if (isErrnoCode(error, 'EEXIST')) {
        refuse('exists', `A file or folder named "${path.basename(fullPath)}" already exists.`);
      }
      throw error;
    }
    await access.approveRoot(fullPath);
    return { path: fullPath };
  });
}

/**
 * Creates a new, empty folder inside the opened folder. Nothing may exist at the path yet and its parent must exist.
 * @param access The allow-list of the window that asked.
 * @param parentDir Absolute path of the parent folder (the opened folder or a folder inside it).
 * @param name Bare folder name.
 * @returns The real path of the new folder (reachable through the opened folder; no file approval is needed).
 */
export function makeFolder(access: AccessScope, parentDir: unknown, name: unknown, userInitiated = false): Promise<CpFileOpResult<{ path: string }>> {
  return guarded(async () => {
    assertValidName(name, 'folder');
    const root = requireRoot(access, 'create folders in it');
    const parent = await resolveFolderInRoot(access, parentDir, root, 'The folder for the new folder does not exist.');
    const target = path.join(parent, name);
    if (!userInitiated) {
      assertSafeTarget(access, target);
    }
    try {
      await fs.mkdir(target);
    } catch (error) {
      if (isErrnoCode(error, 'EEXIST')) {
        refuse('exists', `A file or folder named "${name}" already exists.`);
      }
      throw error;
    }
    return { path: target };
  });
}

/**
 * Moves a file or folder to the OS trash after a native Yes/No confirmation (never the opened folder itself).
 * @param access The allow-list of the window that asked.
 * @param entryPath Absolute path of the file or folder (allowed, not a link).
 * @param hooks Main's confirm box and trash call.
 * @returns `{ok:true}`, or `{ok:false, cancelled:true}` when the user said No.
 */
export function trashFile(access: AccessScope, entryPath: unknown, hooks: ChatFilesHooks): Promise<CpFileOpResult<object>> {
  return guarded(async () => {
    const { real } = await resolveExistingEntry(access, entryPath);
    if (!(await hooks.confirmTrash(path.basename(real), path.dirname(real)))) {
      refuse('cancelled', 'Nothing was deleted.');
    }
    await hooks.trashItem(real);
    access.revokeUnder(real);
    return {};
  }).then((result) => (!result.ok && result.code === 'cancelled' ? { ...result, cancelled: true } : result));
}
