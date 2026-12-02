/**
 * Pinned catalog of the built-in local model (pure, no Electron, no network). Size and SHA-256 are the integrity
 * anchor, hosts are only a transport allow-list. The download manager (modelDownloader.ts) is the only code that
 * uses these sources; the renderer never supplies any of it.
 */

/** A pinned model source. */
export interface CatalogEntry {
  id: string;
  file: string;
  size: number;
  sha256: string;
  url: string;
  hosts: readonly string[];
  label: string;
}

/** Keys of the built-in models (there is one). */
export type ModelKey = 'qwen3.5-0.8b';

/** The built-in model: its sources (preferred first), verification marker and download lock. */
export interface ModelDef {
  key: ModelKey;
  /** Prompt/engine family (`qwen35` is a hybrid recurrent model). */
  family: 'qwen35';
  label: string;
  markerFile: string;
  lockFile: string;
  entries: readonly Readonly<CatalogEntry>[];
}

const freezeEntries = (entries: CatalogEntry[]): readonly Readonly<CatalogEntry>[] =>
  Object.freeze(entries.map((entry): Readonly<CatalogEntry> => Object.freeze({ ...entry, hosts: Object.freeze([...entry.hosts]) })));

/** The built-in model. */
export const MODEL_CATALOG: Readonly<Record<ModelKey, Readonly<ModelDef>>> = Object.freeze({
  'qwen3.5-0.8b': Object.freeze<ModelDef>({
    key: 'qwen3.5-0.8b',
    family: 'qwen35',
    label: 'Qwen3.5-0.8B',
    markerFile: 'model-qwen3.5.json',
    lockFile: 'download-qwen3.5.lock',
    entries: freezeEntries([
      {
        id: 'qwen3.5-0.8b',
        file: 'qwen3.5-0.8b.gguf',
        size: 811843520,
        sha256: '889ea3b9143cdc32146c7d530ce5f3d452ec18069086f6f4167ce9ae72a9691f',
        url: 'https://registry.ollama.ai/v2/library/qwen3.5/blobs/sha256:889ea3b9143cdc32146c7d530ce5f3d452ec18069086f6f4167ce9ae72a9691f',
        hosts: ['registry.ollama.ai', '*.r2.cloudflarestorage.com'],
        label: 'Qwen3.5-0.8B',
      },
    ]),
  }),
});

/** Key of the built-in model. */
export const BUILTIN_MODEL_KEY: ModelKey = 'qwen3.5-0.8b';

/**
 * Files of the former built-in Qwen3-0.6B (model, mirror, partial downloads, marker and lock). Only these names are
 * ever deleted by the legacy cleanup, once the Qwen3.5 model is verified on disk.
 */
export const LEGACY_MODEL_FILES: readonly string[] = Object.freeze([
  'qwen3-0.6b-q4_k_m.gguf',
  'qwen3-0.6b-q4_k_m.gguf.part',
  'qwen3-0.6b-q8_0.gguf',
  'qwen3-0.6b-q8_0.gguf.part',
  'model.json',
  'download.lock',
]);

/** True when `hostname` matches an allow-list pattern (`host` or `*.suffix`, case-insensitive). */
export function hostAllowed(hostname: string, patterns: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return patterns.some((pattern) =>
    pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1 : host === pattern,
  );
}

/** Process exit codes of `--install-model`. */
export const INSTALL_EXIT = Object.freeze({
  OK: 0,
  OTHER: 1,
  CANCELLED: 2,
  OFFLINE: 3,
  INTEGRITY: 4,
  DISK: 5,
  LOCKED: 6,
});

const EXIT_BY_ERROR_CODE: Readonly<Record<string, number>> = Object.freeze({
  cancelled: INSTALL_EXIT.CANCELLED,
  offline: INSTALL_EXIT.OFFLINE,
  integrity: INSTALL_EXIT.INTEGRITY,
  disk: INSTALL_EXIT.DISK,
  locked: INSTALL_EXIT.LOCKED,
});

/**
 * Maps the `ModelError` code of a failed model download to the process exit code.
 * @param code ModelError code, or undefined when the download succeeded.
 * @returns The exit code (0 on success, 1 for an unknown failure).
 */
export function installExitCode(code?: string): number {
  if (code === undefined) {
    return INSTALL_EXIT.OK;
  }
  return EXIT_BY_ERROR_CODE[code] ?? INSTALL_EXIT.OTHER;
}
