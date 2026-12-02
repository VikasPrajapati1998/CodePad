/*
 * Types of the web-need detector of the chat (shared/webIntent.ts, window.CodePadWebIntent). Nothing here is a module.
 */

/** Why a message needs the web: it asks for a search (`explicit`, `lookup`), is time-sensitive (`recent`), holds an address (`url`) or asks about the world (`knowledge`). */
type CodePadWebReason = 'explicit' | 'recent' | 'lookup' | 'url' | 'knowledge';

interface CodePadWebNeed {
  needed: boolean;
  /** The search words (or the address for `url`); '' when nothing is needed. */
  query: string;
  reason: CodePadWebReason | null;
}

interface CodePadWebIntentContext {
  /** The current calendar year (years from year - 1 on count as recent). */
  year: number;
  /** Names of the open tabs; a message that names one is about that file. */
  openNames?: readonly string[];
  /** The start of the selection or the active file; a message whose words mostly come from it is about it. */
  fileSample?: string;
}

interface CodePadWebIntentApi {
  /** Deterministic and conservative: when unsure, the web is not needed. */
  detectWebNeed(message: string, context: CodePadWebIntentContext): CodePadWebNeed;
  /** The message as a search query (filler words removed, at most 200 characters). */
  cleanQuery(message: string): string;
  /** The first http(s) address of a message, or null. */
  urlOf(message: string): string | null;
}

declare var CodePadWebIntent: CodePadWebIntentApi;
