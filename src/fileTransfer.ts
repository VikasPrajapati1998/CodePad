/*
 * Copy and move of files and folders into a folder inside the opened folder (Explorer copy/cut/paste and drag and
 * drop). Main owns the trust: every source and the destination are resolved through the window's allow-list and must
 * lie inside the opened folder (the folder itself is never touched), links and junctions are never followed (a
 * linked source is refused, links inside a copied folder are skipped), a folder cannot go into itself, nothing is ever
 * overwritten (a move onto an existing name fails, a copy gets " copy" / " copy 2"), and the amount copied is capped.
 * Each source reports its own result, so one failure does not stop the others.
 */
import fs from 'fs/promises';
import path from 'path';
import { isErrnoCode } from './errorUtils';
import {
  exists,
  guarded,
  refuse,
  renameNoReplace,
  requireRoot,
  resolveExistingEntry,
  resolveFolderInRoot,
  toFailure,
} from './chatFiles';
import * as fileAccess from './fileAccess';
import type { AccessScope } from './fileAccess';
import { copyName, isSameOrInside } from './fileNames';

const MAX_SOURCES = 200;
const MAX_ENTRIES = 20000;
const MAX_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_DEPTH = 64;
const MAX_COPY_NAMES = 1000;

/** What one call may copy in total; `skipped` counts links and special files that were left out. */
interface Budget {
  entries: number;
  bytes: number;
  skipped: number;
}

/** True when a name found on disk is one the app itself would refuse to create (device names, trailing dot/space). */
function isUnsafeName(name: string): boolean {
  try {
    fileAccess.assertWindowsSafe(`/${name}`);
    return false;
  } catch {
    return true;
  }
}

/** Copies the content of folder `from` into the already created folder `to`; links and special files are skipped. */
async function copyChildren(from: string, to: string, budget: Budget, depth: number): Promise<void> {
  if (depth > MAX_DEPTH) {
    refuse('tooLarge', 'The folder is nested too deeply to copy.');
  }
  for (const name of await fs.readdir(from)) {
    const source = path.join(from, name);
    const target = path.join(to, name);
    budget.entries += 1;
    if (budget.entries > MAX_ENTRIES) {
      refuse('tooLarge', `More than ${MAX_ENTRIES} files and folders cannot be copied at once.`);
    }
    const stat = await fs.lstat(source);
    if (isUnsafeName(name) || stat.isSymbolicLink() || !(stat.isFile() || stat.isDirectory())) {
      budget.skipped += 1;
    } else if (stat.isDirectory()) {
      await fs.mkdir(target);
      await copyChildren(source, target, budget, depth + 1);
    } else {
      budget.bytes += stat.size;
      if (budget.bytes > MAX_BYTES) {
        refuse('tooLarge', 'More than 2 GB cannot be copied at once.');
      }
      await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
    }
  }
}

/**
 * Copies `real` to `target`, which this call creates (it fails with EEXIST when the name is taken). A failed copy
 * removes what this call created.
 */
async function copyTo(real: string, target: string, isDirectory: boolean, budget: Budget): Promise<void> {
  if (!isDirectory) {
    budget.entries += 1;
    budget.bytes += (await fs.stat(real)).size;
    if (budget.bytes > MAX_BYTES) {
      refuse('tooLarge', 'More than 2 GB cannot be copied at once.');
    }
    await fs.copyFile(real, target, fs.constants.COPYFILE_EXCL);
    return;
  }
  await fs.mkdir(target);
  try {
    await copyChildren(real, target, budget, 0);
  } catch (error) {
    await fs.rm(target, { recursive: true, force: true });
    throw error;
  }
}

/** Copies an entry into `folder` under its own name, or under a " copy" name when that one is taken. */
async function copyOne(access: AccessScope, real: string, isDirectory: boolean, folder: string, budget: Budget): Promise<string> {
  if (isDirectory && isSameOrInside(real, folder)) {
    refuse('intoItself', 'A folder cannot be copied into itself.');
  }
  const name = path.basename(real);
  for (let attempt = 0; attempt < MAX_COPY_NAMES; attempt += 1) {
    const target = path.join(folder, attempt === 0 ? name : copyName(name, attempt, isDirectory));
    try {
      await copyTo(real, target, isDirectory, budget);
    } catch (error) {
      if (isErrnoCode(error, 'EEXIST')) {
        continue;
      }
      throw error;
    }
    if (!isDirectory) {
      await access.approveFile(target);
    }
    return target;
  }
  return refuse('exists', 'Too many copies with this name already exist.');
}

/** Move across volumes: copy, then remove the source, and only when the copy contains no links or special files. */
async function moveAcrossVolumes(real: string, target: string, isDirectory: boolean): Promise<void> {
  const budget: Budget = { entries: 0, bytes: 0, skipped: 0 };
  try {
    await copyTo(real, target, isDirectory, budget);
  } catch (error) {
    if (isErrnoCode(error, 'EEXIST')) {
      refuse('exists', `A file or folder named "${path.basename(target)}" already exists in that folder.`);
    }
    throw error;
  }
  if (budget.skipped > 0) {
    await fs.rm(target, { recursive: true, force: true });
    refuse('link', 'This folder contains links and cannot be moved to another drive.');
  }
  await fs.rm(real, { recursive: true, force: true });
}

/** Moves an entry into `folder` keeping its name; nothing is replaced. */
async function moveOne(access: AccessScope, real: string, isDirectory: boolean, folder: string): Promise<string> {
  if (isDirectory && isSameOrInside(real, folder)) {
    refuse('intoItself', 'A folder cannot be moved into itself.');
  }
  const name = path.basename(real);
  const target = path.join(folder, name);
  if (path.relative(path.dirname(real), folder) === '') {
    refuse('unchanged', 'It is already in this folder.');
  }
  if (await exists(target)) {
    refuse('exists', `A file or folder named "${name}" already exists in that folder.`);
  }
  try {
    if (isDirectory) {
      await fs.rename(real, target);
    } else {
      await renameNoReplace(real, target, name);
    }
  } catch (error) {
    if (!isErrnoCode(error, 'EXDEV')) {
      throw error;
    }
    await moveAcrossVolumes(real, target, isDirectory);
  }
  if (isDirectory) {
    access.revokeUnder(real);
  } else {
    access.revokeFile(real);
    await access.approveFile(target);
  }
  return target;
}

/**
 * Copies or moves files and folders into a destination folder inside the opened folder.
 * @param access The allow-list of the window that asked.
 * @param mode `copy` (name collisions get a " copy" suffix) or `move` (a name collision is refused with `exists`).
 * @param sources Absolute paths of the entries (at most 200), all inside the opened folder.
 * @param destDir Absolute path of the destination folder (the opened folder or a folder inside it).
 * @returns One result per source: the new path, or the failure with its code. The call itself fails only for bad input.
 */
export function transferEntries(
  access: AccessScope,
  mode: 'copy' | 'move',
  sources: unknown,
  destDir: unknown,
): Promise<CpFileOpResult<{ items: CpTransferItem[] }>> {
  return guarded(async () => {
    const root = requireRoot(access, mode === 'copy' ? 'copy files in it' : 'move files in it');
    if (!Array.isArray(sources) || sources.length === 0 || sources.length > MAX_SOURCES) {
      refuse('invalid', `Choose between 1 and ${MAX_SOURCES} files or folders.`);
    }
    const folder = await resolveFolderInRoot(access, destDir, root, 'The destination folder does not exist.');
    const budget: Budget = { entries: 0, bytes: 0, skipped: 0 };
    const items: CpTransferItem[] = [];
    for (const source of sources as unknown[]) {
      const from = typeof source === 'string' ? source : '';
      try {
        const { real, isDirectory } = await resolveExistingEntry(access, source);
        if (!fileAccess.isInside(root, real)) {
          refuse('outsideFolder', 'Only files and folders inside the opened folder can be copied or moved.');
        }
        const skippedBefore = budget.skipped;
        const newPath =
          mode === 'copy' ? await copyOne(access, real, isDirectory, folder, budget) : await moveOne(access, real, isDirectory, folder);
        items.push({ from, ok: true, path: newPath, ...(budget.skipped > skippedBefore ? { skipped: budget.skipped - skippedBefore } : {}) });
      } catch (error) {
        items.push({ from, ...toFailure(error) });
      }
    }
    return { items };
  });
}
