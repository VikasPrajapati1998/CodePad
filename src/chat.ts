/*
 * Chat assistant driver. Pure and I/O-free like rewriter.ts: it runs inside the AI utility process for local models
 * and in main for remote models, always with an injected `complete(spec, gen)` primitive, and never touches the
 * filesystem, the network or the logs (the instruction, the file text and the answer are never recorded). Long
 * files and histories are cut to the model's budget (a head and tail excerpt for the file), and an answer is cleaned
 * of reasoning blocks, control tokens and, when it should be a whole file, of a wrapping code fence.
 */
import * as prompts from './aiPrompts';
import type { ChatOutput, ChatPromptInput, ChatTurn } from './aiPrompts';
import type { CompleteFn } from './summarizer';

/** How much of the request fits the model, in characters, and the largest answer in tokens. */
export interface ChatLimits {
  maxFileChars: number;
  maxHistoryChars: number;
  maxTokens: number;
}

/** Input of {@link runChat}. */
export interface ChatJob extends ChatPromptInput {
  limits: ChatLimits;
  complete: CompleteFn;
  /** Cancels the run before the model call. */
  signal?: AbortSignal;
}

/** The cleaned answer and notes for the user (for example that only an excerpt of the file was used). */
export interface ChatResult {
  text: string;
  warnings: string[];
}

const HEAD_SHARE = 0.6;
const MIN_FILE_CHARS = 500;
const MAX_FIT_ATTEMPTS = 3;
const MAX_TURN_CHARS = 600;
const OMITTED = '\n[... part of the file omitted ...]\n';
const THINK_BLOCK = /<think>[\s\S]*?<\/think>/g;
const THINK_OPEN = /<think>[\s\S]*$/;
const SPECIAL_TOKEN = /<\|[^|>]{1,32}\|>/g;
/** Wrapper tags a small model sometimes puts around its answer, such as <response> or </answer>. */
const WRAPPER_TAG = /<\/?(?:response|answer|output|result|reply|file|content|assistant|text|document)\s*>/gi;
const WRAPPING_FENCE = /^\s*(```|~~~)[^\n]*\n([\s\S]*?)\n?\1[ \t]*\s*$/;

/**
 * Cuts text to at most `max` characters, keeping the start and the end.
 * @param text Text to cut.
 * @param max Largest result length in characters.
 * @returns The text itself when it fits, otherwise head + marker + tail.
 */
export function excerpt(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const room = Math.max(0, max - OMITTED.length);
  const head = Math.floor(room * HEAD_SHARE);
  return `${text.slice(0, head)}${OMITTED}${text.slice(text.length - (room - head))}`;
}

/** Keeps the newest turns that fit `maxChars` in total; long turns are cut to their start. */
function fitHistory(history: ChatTurn[], maxChars: number): ChatTurn[] {
  const kept: ChatTurn[] = [];
  let used = 0;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const content = history[i].content.slice(0, Math.min(MAX_TURN_CHARS, Math.max(0, maxChars - used)));
    if (content === '') {
      break;
    }
    used += content.length;
    kept.unshift({ role: history[i].role, content });
  }
  return kept;
}

/**
 * Gives a one-block text the paragraph count the request named: a small model often writes everything on one line.
 * Only a text without any line break is regrouped (sentence by sentence); text that already has structure is kept.
 * @param text Cleaned model text.
 * @param instruction The user's request.
 * @returns The text, in paragraphs separated by one blank line when the request asked for several.
 */
export function shapeParagraphs(text: string, instruction: string): string {
  const { paragraphs } = prompts.requestedShape(instruction);
  const body = text.trim();
  if (paragraphs === null || paragraphs < 2 || /\n/.test(body)) {
    return text;
  }
  const sentences = body.split(/(?<=[.!?])\s+/).filter((sentence) => sentence !== '');
  if (sentences.length < paragraphs) {
    return text;
  }
  const size = Math.ceil(sentences.length / paragraphs);
  const groups: string[] = [];
  for (let index = 0; index < sentences.length; index += size) {
    groups.push(sentences.slice(index, index + size).join(' '));
  }
  return `${groups.join('\n\n')}${text.endsWith('\n') ? '\n' : ''}`;
}

/**
 * Cleans a model answer: drops reasoning blocks and control tokens and, for a whole file, a code fence around it.
 * @param raw Model output.
 * @param output What the answer should be.
 * @returns The text to give the user (may be empty).
 */
export function cleanChatAnswer(raw: string, output: ChatOutput): string {
  let text = raw.replace(THINK_BLOCK, '').replace(THINK_OPEN, '').replace(SPECIAL_TOKEN, '').replace(WRAPPER_TAG, '').replace(/\r\n?/g, '\n');
  if (output !== 'answer') {
    const fenced = WRAPPING_FENCE.exec(text);
    text = (fenced ? fenced[2] : text).replace(/^\n+/, '').replace(/\s+$/, '');
    return text === '' ? '' : `${text}\n`;
  }
  return text.trim();
}

/**
 * The text of an answer still being generated, for streaming: reasoning blocks (also an unfinished one) and control
 * tokens are dropped; nothing else is changed.
 * @param raw Model output so far.
 * @returns The text to show while the answer grows.
 */
export function partialChatText(raw: string): string {
  return raw.replace(THINK_BLOCK, '').replace(THINK_OPEN, '').replace(SPECIAL_TOKEN, '');
}

const codeOf = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined;

const WEB_CUT = '\n[... remaining web sources omitted ...]';

/**
 * Cuts a web sources block (shared/webContext.ts) to `max` characters without leaving a source block open: when the
 * cut falls inside a `<<<` block, the block is closed with `>>>` (the builder defuses those markers inside web text,
 * so only its own delimiters exist).
 * @param text The block.
 * @param max Largest length.
 * @returns The block, cut and closed when needed.
 */
export function fitWebContext(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const closing = `${WEB_CUT}\n>>>`;
  const cut = text.slice(0, Math.max(0, max - closing.length));
  return cut.lastIndexOf('<<<') > cut.lastIndexOf('>>>') ? `${cut}${closing}` : `${cut}${WEB_CUT}`;
}

/**
 * Answers one chat request with a single model call. Web sources share the file budget (the file keeps at least
 * MIN_FILE_CHARS). When the prompt does not fit the model (E_PROMPT_TOO_LONG) the file excerpt and the web sources
 * are halved and the call repeated a few times.
 * @param job Request, limits and the generation primitive.
 * @returns The cleaned text and warnings.
 * @throws {Error} `E_ABORTED` when cancelled; `E_EMPTY` when the model produced no text; the primitive's own errors.
 */
export async function runChat({ instruction, hint, fileName, fileText, history, output, webContext, limits, complete, signal }: ChatJob): Promise<ChatResult> {
  const warnings: string[] = [];
  const webText = webContext !== undefined && webContext.trim() !== '' ? webContext : '';
  const hasWeb = webText !== '';
  let webChars = Math.min(webText.length, limits.maxFileChars);
  let fileChars = Math.max(MIN_FILE_CHARS, limits.maxFileChars - webChars);
  for (let attempt = 1; ; attempt += 1) {
    if (signal?.aborted) {
      throw Object.assign(new Error('The request was cancelled.'), { name: 'AbortError', code: 'E_ABORTED' });
    }
    const shown = fileText === undefined ? undefined : excerpt(fileText, fileChars);
    const web = hasWeb ? fitWebContext(webText, webChars) : undefined;
    const { spec, gen } = prompts.buildChatPrompt(
      { instruction, hint, fileName, fileText: shown, history: fitHistory(history, limits.maxHistoryChars), output, webContext: web },
      limits.maxTokens,
    );
    try {
      const raw = await complete(spec, gen);
      if (fileText !== undefined && shown !== fileText) {
        warnings.push('The file is longer than the model can read, so only its start and end were used.');
      }
      if (hasWeb && web !== webText) {
        warnings.push('The web sources were longer than the model can read, so only their start was used.');
      }
      const text = shapeParagraphs(cleanChatAnswer(raw, output), instruction);
      if (text === '') {
        throw Object.assign(new Error('The model returned no text.'), { code: 'E_EMPTY' });
      }
      return { text, warnings };
    } catch (error) {
      const canShrinkFile = fileText !== undefined && fileChars > MIN_FILE_CHARS;
      const canShrinkWeb = webChars > MIN_FILE_CHARS;
      if (codeOf(error) !== 'E_PROMPT_TOO_LONG' || attempt >= MAX_FIT_ATTEMPTS || (!canShrinkFile && !canShrinkWeb)) {
        throw error;
      }
      fileChars = Math.max(MIN_FILE_CHARS, Math.floor(fileChars / 2));
      webChars = canShrinkWeb ? Math.max(MIN_FILE_CHARS, Math.floor(webChars / 2)) : webChars;
    }
  }
}
