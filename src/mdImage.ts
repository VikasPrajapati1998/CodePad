/*
 * Pure rules for the images of the Markdown preview (unit-tested): which references may be read from disk, which
 * extensions count as images, and a magic-byte check of the bytes before they are sent to the renderer as a data: URL.
 * Nothing here touches the disk; fileAccess.ts applies the allow-list.
 */

/** Largest image file the preview reads (the data: URL is about a third bigger). */
export const MAX_MD_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_REFERENCE_CHARS = 1024;

/** Image extensions the preview serves from disk, with the MIME type of the data: URL. */
export const MD_IMAGE_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
};

export type MdImageCode = 'invalid' | 'remote' | 'type' | 'denied' | 'missing' | 'too-large' | 'unreadable';

export type LocalReference = { ok: true; relative: string; ext: string } | { ok: false; code: 'invalid' | 'remote' | 'type' };

/** Lower-case extension (with the dot) of the last path segment, or ''. */
function extensionOf(name: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

/**
 * Checks a markdown image target and reduces it to a relative path with '/' separators. Anything with a scheme
 * (http, file, data, a drive letter), a UNC or absolute start, a colon (alternate data stream), a NUL byte or a
 * non-image extension is refused; http(s) is reported as 'remote' because the preview never fetches it.
 */
export function localImageReference(reference: unknown): LocalReference {
  if (typeof reference !== 'string') {
    return { ok: false, code: 'invalid' };
  }
  const text = reference.trim();
  if (text === '' || text.length > MAX_REFERENCE_CHARS || /[\u0000-\u001f]/.test(text)) {
    return { ok: false, code: 'invalid' };
  }
  if (/^https?:/i.test(text)) {
    return { ok: false, code: 'remote' };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || /^[\\/]/.test(text)) {
    return { ok: false, code: 'invalid' };
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(text.replace(/[?#].*$/s, ''));
  } catch {
    return { ok: false, code: 'invalid' };
  }
  const relative = decoded.replace(/\\/g, '/');
  if (relative === '' || relative.includes(':') || /[\u0000-\u001f]/.test(relative) || relative.endsWith('/')) {
    return { ok: false, code: 'invalid' };
  }
  const ext = extensionOf(relative);
  if (!Object.prototype.hasOwnProperty.call(MD_IMAGE_MIME, ext)) {
    return { ok: false, code: 'type' };
  }
  return { ok: true, relative, ext };
}

const startsWith = (bytes: Uint8Array, signature: readonly number[], at = 0): boolean =>
  bytes.length >= at + signature.length && signature.every((value, index) => bytes[at + index] === value);

/** True when the bytes look like the image type the extension names (a renamed text or binary file is refused). */
export function matchesImageType(ext: string, bytes: Uint8Array): boolean {
  switch (ext) {
    case '.png':
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47]);
    case '.jpg':
    case '.jpeg':
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case '.gif':
      return startsWith(bytes, [0x47, 0x49, 0x46, 0x38]);
    case '.webp':
      return startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8);
    case '.bmp':
      return startsWith(bytes, [0x42, 0x4d]);
    case '.ico':
      return startsWith(bytes, [0x00, 0x00, 0x01, 0x00]);
    case '.avif':
      return startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4);
    case '.svg':
      return Buffer.from(bytes.subarray(0, 4096)).toString('utf8').includes('<svg');
    default:
      return false;
  }
}

/** The data: URL of image bytes, or null when the extension is not an image type or the bytes do not match it. */
export function imageDataUrl(ext: string, bytes: Uint8Array): { dataUrl: string; mime: string } | null {
  const mime = Object.prototype.hasOwnProperty.call(MD_IMAGE_MIME, ext) ? MD_IMAGE_MIME[ext] : undefined;
  if (mime === undefined || !matchesImageType(ext, bytes)) {
    return null;
  }
  return { dataUrl: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`, mime };
}
