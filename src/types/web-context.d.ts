/*
 * Types of the web context builder (shared/webContext.ts, window.CodePadWebContext). Nothing here is a module.
 * CpWebResult / CpWebSource (codepad-api.d.ts) are assignable to the input types below.
 */

interface CodePadWebContextSource {
  title: string;
  url: string;
  host: string;
  snippet?: string;
  text?: string;
  ok: boolean;
}

interface CodePadWebContextResult {
  sources: CodePadWebContextSource[];
}

interface CodePadWebContextApi {
  /** First line of every block (labels the text as untrusted). */
  readonly HEADER: string;
  /** Numbered, delimited, read-only block of the usable sources within `charBudget` characters ('' when none fits). */
  build(result: CodePadWebContextResult, charBudget: number): string;
  /** "Sources: [1] host, [2] host" ('' when there is no usable source). */
  sourcesLine(result: CodePadWebContextResult): string;
  /** The numbered sources, same numbering as `build`. */
  citations(result: CodePadWebContextResult): Array<{ number: number; title: string; url: string; host: string }>;
}

declare var CodePadWebContext: CodePadWebContextApi;
