/**
 * Entry point of the AI utility process. Runs node-llama-cpp (ESM, loaded with dynamic import) and answers the
 * protocol of aiEngine.ts (see aiProtocol.ts) over `process.parentPort`. It has no network access and never logs
 * content.
 */

import * as fs from 'fs/promises';
import type {
  Llama,
  LlamaCompletion,
  LlamaContext,
  LlamaContextSequence,
  LlamaModel,
  Token,
} from 'node-llama-cpp' with { 'resolution-mode': 'import' };
import * as prompts from './aiPrompts';
import type { GenTask, ModelFamily, PromptSpec, UntrustedGen } from './aiPrompts';
import { TEXT_JOB_CONTEXT_TOKENS } from './aiProtocol';
import type { EngineInfo, WorkerMessage, WorkerRequest } from './aiProtocol';

/** The node-llama-cpp module (an ES module, so it is only ever loaded with a dynamic import). */
type NodeLlama = typeof import('node-llama-cpp', { with: { 'resolution-mode': 'import' } });

/** The slice of Electron's utility-process `process.parentPort` this worker uses (missing from @types/node). */
interface ParentPort {
  postMessage(message: WorkerMessage): void;
  on(event: 'message', listener: (event: { data: WorkerRequest }) => void): void;
}

/** Fields of a thrown value this file looks at. */
interface ErrorLike {
  code?: unknown;
  name?: unknown;
  message?: unknown;
}

/** A context with one long-lived sequence and the completion helper bound to it. */
interface Slot {
  context: LlamaContext;
  sequence: LlamaContextSequence;
  completion: LlamaCompletion;
}

interface CompletionResult {
  text: string;
  stopReason: string;
  /** What the model produced first (for the "no text" error message). */
  firstToken?: string;
}

type InitRequest = Extract<WorkerRequest, { type: 'init' }>;
type SelfTestRequest = Extract<WorkerRequest, { type: 'selfTest' }>;
type SuggestRequest = Extract<WorkerRequest, { type: 'suggest' }>;
type SummarizeRequest = Extract<WorkerRequest, { type: 'summarize' }>;
type RewriteRequest = Extract<WorkerRequest, { type: 'rewrite' }>;
type ChatRequest = Extract<WorkerRequest, { type: 'chat' }>;

// Network kill-switch: installed before node-llama-cpp (or anything else) is imported. It patches the JS-level
// network APIs only; native sockets, dgram, http2 or child_process are not covered and the process is not OS
// sandboxed. It is defence in depth: the real protection is that main only hands over files whose GGUF header
// passed ggufHeader.ts and that the user confirmed a non-curated model (aiIpc.ts).
(function disableNetwork(): void {
  const blocked = (): never => {
    throw new Error('Network is disabled in the AI engine');
  };
  ['fetch', 'WebSocket'].forEach((name) =>
    Object.defineProperty(globalThis, name, { value: blocked, writable: true, configurable: true }),
  );
  // The live module objects are patched, so they are loaded with require instead of imported as namespaces.
  const load = (name: string): Record<string, unknown> => require(name) as Record<string, unknown>;
  const http = load('http');
  const https = load('https');
  const net = load('net');
  const tls = load('tls');
  const dns = load('dns');
  http['request'] = blocked;
  http['get'] = blocked;
  https['request'] = blocked;
  https['get'] = blocked;
  net['connect'] = blocked;
  net['createConnection'] = blocked;
  tls['connect'] = blocked;
  dns['lookup'] = blocked;
  (dns['promises'] as Record<string, unknown>)['lookup'] = blocked;
  (require('module') as typeof import('module')).syncBuiltinESMExports();
})();

process.env.NODE_LLAMA_CPP_SKIP_DOWNLOAD = 'true';
process.env.NODE_LLAMA_CPP_LOG_LEVEL = 'error';

// 2048 tokens hold header + scope + a 2000-char window + up to 128 generated tokens; the KV cache of a small model
// costs on the order of 100 KiB per token, so this slot grows by a few hundred MiB at most.
const SUGGEST_CONTEXT = 2048;
const SUMMARY_CONTEXT = TEXT_JOB_CONTEXT_TOKENS;
// Chat streaming: at most one partial-text message per interval, and only when the text grew.
const PARTIAL_INTERVAL_MS = 150;
const TRIM_STEP_TOKENS = 64;
const SAFETY_TOKENS = 16;
const MAX_RAW_CHARS = 40000;
const MAX_CHAT_CHARS = 60000;
/** Same limit as aiIpc.ts (web sources block of a chat request). */
const MAX_CHAT_WEB_CHARS = 24000;
const MAX_SUMMARY_CHARS = 2000000;
const MAX_NAME_CHARS = 200;
const MAX_ERROR_CHARS = 200;
const STYLES = new Set<string>(['both', 'paragraph', 'bullets']);
const REWRITE_MODES = new Set<string>(['grammar', 'restructure']);
const MAX_INSTRUCTION_CHARS = 500;
const LANGUAGE_ID = /^[A-Za-z0-9_.+-]{1,40}$/;
const CHAT_OUTPUTS = new Set<string>(['answer', 'file', 'write']);
const MAX_CHAT_INSTRUCTION_CHARS = 2000;
const MAX_CHAT_HISTORY = 8;
const MAX_CHAT_TURN_CHARS = 4000;

const parent = (process as NodeJS.Process & { parentPort: ParentPort }).parentPort;
const jobs = new Map<number, AbortController>();
let nlc: NodeLlama | null = null;
let llama: Llama | null = null;
let model: LlamaModel | null = null;
let suggestSlot: Slot | null = null;
let initializing: Promise<EngineInfo> | null = null;
let engineThreads = 1;
let family: ModelFamily = 'qwen3';
/** The loaded model is a hybrid recurrent one (see HYBRID_ARCHITECTURES). */
let hybrid = false;

const send = (message: WorkerMessage): void => parent.postMessage(message);

const errorLike = (error: unknown): ErrorLike => (typeof error === 'object' && error !== null ? error : {});

const messageOf = (error: unknown): string => {
  const { message } = errorLike(error);
  return String(message ?? error);
};

function requireEngine(): NodeLlama {
  if (!nlc) {
    throw new Error('The AI engine is not loaded.');
  }
  return nlc;
}

function requireModel(): LlamaModel {
  if (!model) {
    throw new Error('The AI engine is not loaded.');
  }
  return model;
}

function abortError(): Error {
  return Object.assign(new Error('The request was cancelled.'), { name: 'AbortError', code: 'E_ABORTED' });
}

function codeOf(error: unknown): string {
  const { code, name } = errorLike(error);
  if (code === 'E_PROMPT_TOO_LONG' || code === 'E_ABORTED') {
    return code;
  }
  return name === 'AbortError' ? 'E_ABORTED' : 'E_ENGINE';
}

/** Plain strings plus, for template tags, the special-token form so both spellings stop generation. */
function stopTriggers(stop: string[]): (string | InstanceType<NodeLlama['LlamaText']>)[] {
  const { LlamaText, SpecialTokensText } = requireEngine();
  return stop.flatMap((item) =>
    prompts.SPECIAL_TOKENS.includes(item) ? [item, new LlamaText(new SpecialTokensText(item))] : [item],
  );
}

/** Forbids the "<think>" token so the model cannot open a new thinking block. */
function noThinkBias(): InstanceType<NodeLlama['TokenBias']> {
  const { TokenBias, LlamaText, SpecialTokensText } = requireEngine();
  return new TokenBias(requireModel().tokenizer).set(new LlamaText(new SpecialTokensText('<think>')), 'never');
}

function tokenizeSpec(rawSpec: PromptSpec): Token[] {
  const { LlamaText, SpecialTokensText } = requireEngine();
  const loaded = requireModel();
  const spec = prompts.specForFamily(rawSpec, family);
  if (spec?.kind === 'raw' && typeof spec.text === 'string' && spec.text.length <= MAX_RAW_CHARS) {
    return loaded.tokenize(spec.text, false);
  }
  if (
    spec?.kind === 'chat' &&
    [spec.system, spec.user, spec.assistantPrefix].every((part) => typeof part === 'string') &&
    spec.system.length + spec.user.length <= MAX_CHAT_CHARS
  ) {
    const values = prompts.chatSegments(spec).map((part) => (part.special ? new SpecialTokensText(part.text) : part.text));
    return new LlamaText(...values).tokenize(loaded.tokenizer);
  }
  throw Object.assign(new Error('Invalid prompt.'), { code: 'E_ENGINE' });
}

/**
 * Runs one completion on a long-lived sequence (the unchanged prefix is not re-evaluated; a hybrid model starts empty).
 * Resolves `{text, stopReason}`; throws AbortError when `signal` aborts, E_PROMPT_TOO_LONG when the prompt does not fit
 * (or, with `trimToFit`, drops the oldest tokens in steps so the kept window stays stable).
 * `onText` receives the whole text generated so far after each chunk (not after a detected loop).
 */
async function complete(
  slot: Slot,
  spec: PromptSpec,
  genInput: UntrustedGen | null | undefined,
  signal: AbortSignal,
  { task, trimToFit = false, onText }: { task: GenTask; trimToFit?: boolean; onText?: (text: string) => void }
): Promise<CompletionResult> {
  const gen = prompts.sanitizeGen({ ...genInput, ...prompts.genProfile(family, task) });
  let tokens = tokenizeSpec(spec);
  // A hybrid model has no per-token cache to trim or shift: every call starts from an empty sequence, and a prompt
  // that does not fit is refused instead of being cut.
  if (hybrid) {
    await slot.sequence.clearHistory();
  }
  const budget = slot.sequence.contextSize - gen.maxTokens - SAFETY_TOKENS;
  if (tokens.length > budget) {
    if (!trimToFit || hybrid) {
      throw Object.assign(new Error('The prompt is too long for the AI context.'), { code: 'E_PROMPT_TOO_LONG' });
    }
    tokens = tokens.slice(Math.ceil((tokens.length - budget) / TRIM_STEP_TOKENS) * TRIM_STEP_TOKENS);
  }
  const loop = new AbortController();
  let text = '';
  let cutAt: number | null = null;
  let firstToken: string | undefined;
  // Chat answers already start after an empty think block: a new "<think>" would only end in a stop trigger with no text.
  const tokenBias = spec?.kind === 'chat' ? noThinkBias() : undefined;
  try {
    const result = await slot.completion.generateCompletionWithMeta(tokens, {
      ...(tokenBias ? { tokenBias } : {}),
      onToken(generated: Token[]) {
        if (firstToken === undefined) {
          firstToken = requireModel().detokenize(generated, true);
        }
      },
      maxTokens: gen.maxTokens,
      temperature: gen.temperature,
      topK: gen.topK,
      topP: gen.topP,
      minP: gen.minP,
      seed: gen.seed,
      repeatPenalty: gen.repeatPenalty,
      customStopTriggers: stopTriggers(gen.stop),
      signal: AbortSignal.any([signal, loop.signal]),
      stopOnAbortSignal: false,
      onTextChunk(chunk: string) {
        text += chunk;
        const guard = cutAt === null ? prompts.loopGuard(text) : null;
        if (guard?.loop) {
          cutAt = guard.cutAt;
          loop.abort();
        } else if (cutAt === null) {
          onText?.(text);
        }
      },
    });
    return { text: result.response, stopReason: result.metadata.stopReason, firstToken };
  } catch (error) {
    if (signal.aborted) {
      throw abortError();
    }
    if (cutAt !== null) {
      return { text: text.slice(0, cutAt), stopReason: 'loop' };
    }
    throw error;
  }
}

async function createSlot(contextSize: number, threads: number): Promise<Slot> {
  const context = await requireModel().createContext({ contextSize, threads, sequences: 1, flashAttention: false });
  const sequence = context.getSequence();
  return { context, sequence, completion: new (requireEngine().LlamaCompletion)({ contextSequence: sequence }) };
}

async function disposeSlot(slot: Slot | null): Promise<void> {
  if (slot) {
    await slot.context.dispose();
  }
}

/** Architectures whose context is recurrent state (no per-token cache): reuse and shifting are impossible. */
const HYBRID_ARCHITECTURES: ReadonlySet<string> = new Set(['qwen35', 'qwen35moe', 'qwen3next', 'mamba', 'mamba2', 'rwkv6', 'rwkv7', 'jamba', 'falcon-h1']);

/** The tokens the chat template relies on: each must be exactly one token for the model to follow it. */
const TEMPLATE_TOKENS: readonly string[] = Object.freeze(['<|im_start|>', '<|im_end|>', '<think>', '</think>']);

/** `general.architecture` of the loaded model, or null. */
function architectureOf(loaded: LlamaModel): string | null {
  const info: { metadata?: { general?: { architecture?: unknown } } } = loaded.fileInfo;
  const arch = info.metadata?.general?.architecture;
  return typeof arch === 'string' ? arch : null;
}

/** Fails the load, with a message that names the token, when a template token is not a single token. */
function checkTemplateTokens(loaded: LlamaModel): void {
  for (const token of TEMPLATE_TOKENS) {
    const count = loaded.tokenize(token, true).length;
    if (count !== 1) {
      throw new Error(`The model cannot be used: "${token}" is ${count} tokens instead of one.`);
    }
  }
}

async function loadEngine({
  modelPath,
  size,
  threads,
  modelFamily,
}: {
  modelPath: string;
  size: number;
  threads: number;
  modelFamily: ModelFamily;
}): Promise<EngineInfo> {
  const stat = await fs.stat(modelPath);
  if (!stat.isFile() || stat.size !== size) {
    throw new Error('The model file is missing or has an unexpected size.');
  }
  engineThreads = threads;
  family = modelFamily;
  const marks: [string, number][] = [['start', performance.now()]];
  const mark = (label: string): void => {
    marks.push([label, performance.now()]);
  };
  // Each step is announced before it starts, so the supervisor can name the one a hung load is stuck in.
  send({ type: 'step', label: 'import' });
  const lib = await import('node-llama-cpp');
  nlc = lib;
  mark('import');
  send({ type: 'step', label: 'getLlama' });
  const apple = process.platform === 'darwin' && process.arch === 'arm64';
  const options = {
    build: 'never' as const,
    usePrebuiltBinaries: true,
    skipDownload: true,
    progressLogs: false,
    logLevel: lib.LlamaLogLevel.error,
  };
  let gpu = false;
  try {
    llama = await lib.getLlama({ ...options, gpu: apple ? 'metal' : false });
    gpu = apple;
    mark('getLlama');
    send({ type: 'step', label: 'loadModel' });
    model = await llama.loadModel({ modelPath, gpuLayers: apple ? 'max' : 0, useMmap: true });
    mark('loadModel');
  } catch (error) {
    if (!apple) {
      throw error;
    }
    if (llama) {
      await llama.dispose();
    }
    gpu = false;
    llama = await lib.getLlama({ ...options, gpu: false });
    model = await llama.loadModel({ modelPath, gpuLayers: 0, useMmap: true });
  }
  const arch = architectureOf(requireModel());
  hybrid = family === 'qwen35' || (arch !== null && HYBRID_ARCHITECTURES.has(arch));
  if (family === 'qwen35') {
    send({ type: 'step', label: 'tokens' });
    checkTemplateTokens(requireModel());
  }
  send({ type: 'step', label: 'context' });
  const slot = await createSlot(SUGGEST_CONTEXT, threads);
  suggestSlot = slot;
  mark('context');
  send({ type: 'step', label: 'warmup' });
  await slot.sequence.evaluateWithoutGeneratingNewTokens(requireModel().tokenize('Hello', false));
  await slot.sequence.clearHistory();
  mark('warmup');
  // Milliseconds spent in each load step, so a slow start can be traced to one of them.
  const timings = Object.fromEntries(
    marks.slice(1).map(([label, at], index): [string, number] => [label, Math.round(at - marks[index][1])]),
  );
  return { gpu: gpu ? 'metal' : null, threads, modelId: null, arch, hybrid, timings };
}

async function handleInit(message: InitRequest): Promise<void> {
  const { modelPath, modelId, size, threads, family: modelFamily } = message;
  if (
    typeof modelPath !== 'string' ||
    typeof modelId !== 'string' ||
    !Number.isSafeInteger(size) ||
    !Number.isInteger(threads) ||
    threads < 1 ||
    threads > 64 ||
    (modelFamily !== 'qwen3' && modelFamily !== 'qwen35')
  ) {
    send({ type: 'initError', message: 'Invalid init message.' });
    return;
  }
  if (!initializing) {
    initializing = loadEngine({ modelPath, size, threads, modelFamily });
  }
  try {
    const info = await initializing;
    send({ type: 'ready', info: { ...info, modelId } });
  } catch (error) {
    send({ type: 'initError', message: messageOf(error).slice(0, MAX_ERROR_CHARS) });
  }
}

function startJob(id: number): AbortController {
  const controller = new AbortController();
  jobs.set(id, controller);
  return controller;
}

async function handleSuggest({ id, prompt, gen }: SuggestRequest): Promise<void> {
  const controller = startJob(id);
  try {
    if (!suggestSlot) {
      throw new Error('The AI engine is not loaded.');
    }
    const { text, stopReason } = await complete(suggestSlot, prompt, gen, controller.signal, { task: 'suggest', trimToFit: true });
    send({ type: 'suggestResult', id, text, stopReason });
  } catch (error) {
    send({ type: 'error', id, code: codeOf(error), message: messageOf(error).slice(0, MAX_ERROR_CHARS) });
  } finally {
    jobs.delete(id);
  }
}

async function handleSummarize({ id, text, name, style, chunkTokens, modelLabel }: SummarizeRequest): Promise<void> {
  const controller = startJob(id);
  let slot: Slot | null = null;
  try {
    if (
      !model ||
      typeof text !== 'string' ||
      text.length === 0 ||
      text.length > MAX_SUMMARY_CHARS ||
      typeof name !== 'string' ||
      name.length > MAX_NAME_CHARS ||
      !STYLES.has(style) ||
      !Number.isInteger(chunkTokens) ||
      chunkTokens < 600 ||
      chunkTokens > 2400
    ) {
      throw new Error('Invalid summarize request.');
    }
    const summarizer = require('./summarizer') as typeof import('./summarizer');
    const created = await createSlot(SUMMARY_CONTEXT, engineThreads);
    slot = created;
    const result = await summarizer.summarize({
      text,
      name,
      style,
      chunkTokens,
      modelLabel: typeof modelLabel === 'string' && modelLabel ? modelLabel.slice(0, 80) : undefined,
      contextTokens: SUMMARY_CONTEXT,
      prompts,
      signal: controller.signal,
      complete: async (spec, gen) => {
        const { text: output } = await complete(created, spec, gen, controller.signal, { task: 'summary' });
        return `${spec.assistantPrefix ?? ''}${output}`;
      },
      onProgress: (progress) =>
        send({
          type: 'progress',
          id,
          phase: progress.phase,
          current: progress.current ?? 0,
          total: progress.total ?? 0,
          markdown: progress.markdown ?? null,
        }),
    });
    send({ type: 'summaryResult', id, markdown: result.markdown, stats: result.stats });
  } catch (error) {
    send({ type: 'error', id, code: codeOf(error), message: messageOf(error).slice(0, MAX_ERROR_CHARS) });
  } finally {
    jobs.delete(id);
    await disposeSlot(slot).catch(() => {});
  }
}

/** The optional learned style sentence: absent or a short string. */
const isValidHint = (hint: unknown): boolean => hint === undefined || (typeof hint === 'string' && hint.length <= prompts.MAX_HINT_CHARS);

/** Grammar check / rewrite of one text (rewriter.ts) on a fresh summary-sized context. */
async function handleRewrite({ id, text, mode, instruction, hint, languageId, chunkTokens, maxOutputTokens }: RewriteRequest): Promise<void> {
  const controller = startJob(id);
  let slot: Slot | null = null;
  try {
    if (
      !model ||
      typeof text !== 'string' ||
      text.length === 0 ||
      text.length > MAX_SUMMARY_CHARS ||
      !REWRITE_MODES.has(mode) ||
      typeof instruction !== 'string' ||
      instruction.length > MAX_INSTRUCTION_CHARS ||
      !isValidHint(hint) ||
      typeof languageId !== 'string' ||
      !LANGUAGE_ID.test(languageId) ||
      !Number.isInteger(chunkTokens) ||
      chunkTokens < 200 ||
      chunkTokens > 2400 ||
      !Number.isInteger(maxOutputTokens) ||
      maxOutputTokens < 128 ||
      maxOutputTokens > 1024
    ) {
      throw new Error('Invalid rewrite request.');
    }
    const rewriter = require('./rewriter') as typeof import('./rewriter');
    const created = await createSlot(SUMMARY_CONTEXT, engineThreads);
    slot = created;
    const result = await rewriter.rewrite({
      text,
      mode,
      instruction,
      hint,
      languageId,
      chunkTokens,
      maxOutputTokens,
      signal: controller.signal,
      complete: async (spec, gen) => {
        const { text: output, stopReason, firstToken } = await complete(created, spec, gen, controller.signal, { task: mode === 'grammar' ? 'grammar' : 'rewrite' });
        if (output.trim() === '') {
          // Lets the rewriter name why generation produced nothing (it retries with a shorter prompt).
          throw Object.assign(new Error(`generation stopped by "${stopReason}" before any text (first token: ${JSON.stringify(firstToken ?? "none")})`), { code: 'E_EMPTY' });
        }
        return `${spec.assistantPrefix ?? ''}${output}`;
      },
      onProgress: (progress) =>
        send({ type: 'progress', id, phase: 'rewrite', current: progress.current, total: progress.total, markdown: null }),
    });
    send({ type: 'rewriteResult', id, text: result.text, warnings: result.warnings, changes: result.changes, stats: result.stats });
  } catch (error) {
    send({ type: 'error', id, code: codeOf(error), message: messageOf(error).slice(0, MAX_ERROR_CHARS) });
  } finally {
    jobs.delete(id);
    await disposeSlot(slot).catch(() => {});
  }
}

/** Chat request (chat.ts) on a fresh summary-sized context; the file is cut to the limits main computed. */
async function handleChat({ id, instruction, hint, fileName, fileText, history, output, webContext, limits }: ChatRequest): Promise<void> {
  const controller = startJob(id);
  let slot: Slot | null = null;
  try {
    if (
      !model ||
      typeof instruction !== 'string' ||
      instruction.length === 0 ||
      instruction.length > MAX_CHAT_INSTRUCTION_CHARS ||
      !isValidHint(hint) ||
      (fileName !== undefined && (typeof fileName !== 'string' || fileName.length > MAX_NAME_CHARS)) ||
      (fileText !== undefined && (typeof fileText !== 'string' || fileText.length > MAX_CHAT_CHARS)) ||
      (webContext !== undefined && (typeof webContext !== 'string' || webContext.length > MAX_CHAT_WEB_CHARS)) ||
      !Array.isArray(history) ||
      history.length > MAX_CHAT_HISTORY ||
      !history.every(
        (turn) => (turn?.role === 'user' || turn?.role === 'assistant') && typeof turn.content === 'string' && turn.content.length <= MAX_CHAT_TURN_CHARS
      ) ||
      !CHAT_OUTPUTS.has(output) ||
      !Number.isInteger(limits?.maxFileChars) ||
      limits.maxFileChars < 200 ||
      limits.maxFileChars > MAX_CHAT_CHARS ||
      !Number.isInteger(limits.maxHistoryChars) ||
      limits.maxHistoryChars < 0 ||
      limits.maxHistoryChars > MAX_CHAT_CHARS ||
      !Number.isInteger(limits.maxTokens) ||
      limits.maxTokens < 1 ||
      limits.maxTokens > 1024
    ) {
      throw new Error('Invalid chat request.');
    }
    const chat = require('./chat') as typeof import('./chat');
    const created = await createSlot(SUMMARY_CONTEXT, engineThreads);
    slot = created;
    send({ type: 'progress', id, phase: 'chat', current: 0, total: 1, markdown: null });
    const result = await chat.runChat({
      instruction,
      hint,
      fileName,
      fileText,
      history,
      output,
      webContext,
      limits,
      signal: controller.signal,
      complete: async (spec, gen) => {
        let sentLength = 0;
        let sentAt = 0;
        const onText = (raw: string): void => {
          const now = Date.now();
          if (now - sentAt < PARTIAL_INTERVAL_MS) {
            return;
          }
          const text = chat.partialChatText(raw);
          if (text.length > sentLength) {
            sentLength = text.length;
            sentAt = now;
            send({ type: 'partial', id, text });
          }
        };
        const { text: answer, stopReason, firstToken } = await complete(created, spec, gen, controller.signal, { task: output === 'answer' ? 'chat' : 'edit', onText });
        if (answer.trim() === '') {
          throw Object.assign(new Error(`generation stopped by "${stopReason}" before any text (first token: ${JSON.stringify(firstToken ?? "none")})`), { code: 'E_EMPTY' });
        }
        return `${spec.assistantPrefix ?? ''}${answer}`;
      },
    });
    send({ type: 'chatResult', id, text: result.text, warnings: result.warnings });
  } catch (error) {
    send({ type: 'error', id, code: codeOf(error), message: messageOf(error).slice(0, MAX_ERROR_CHARS) });
  } finally {
    jobs.delete(id);
    await disposeSlot(slot).catch(() => {});
  }
}

/** One short answer on a fresh text context: a diagnostic of the loaded model (empty or "thinking" output fails it). */
async function handleSelfTest({ id }: SelfTestRequest): Promise<void> {
  const controller = startJob(id);
  let slot: Slot | null = null;
  try {
    if (!model) {
      throw new Error('The AI engine is not loaded.');
    }
    const created = await createSlot(SUMMARY_CONTEXT, engineThreads);
    slot = created;
    const spec: PromptSpec = { kind: 'chat', system: 'You are a helpful assistant.', user: 'Reply with the single word OK.', assistantPrefix: '' };
    const gen = { maxTokens: 16, temperature: 0, topK: 1, topP: 1, minP: 0, seed: 1, repeatPenalty: null, stop: ['<|im_end|>', '<|im_start|>'] };
    const { text } = await complete(created, spec, gen, controller.signal, { task: 'edit' });
    const answer = text.trim();
    const ok = answer !== '' && !/<\/?think>/.test(answer);
    send({ type: 'selfTestResult', id, ok, message: ok ? 'The model answered.' : answer === '' ? 'The model returned no text.' : 'The model answered with a thinking block.' });
  } catch (error) {
    send({ type: 'selfTestResult', id, ok: false, message: messageOf(error).slice(0, MAX_ERROR_CHARS) });
  } finally {
    jobs.delete(id);
    await disposeSlot(slot).catch(() => {});
  }
}

async function handleDispose(): Promise<void> {
  jobs.forEach((controller) => controller.abort());
  try {
    await disposeSlot(suggestSlot);
    if (model) {
      await model.dispose();
    }
    if (llama) {
      await llama.dispose();
    }
  } finally {
    process.exit(0);
  }
}

parent.on('message', ({ data }) => {
  switch (data?.type) {
    case 'init':
      handleInit(data);
      break;
    case 'selfTest':
      handleSelfTest(data);
      break;
    case 'suggest':
      handleSuggest(data);
      break;
    case 'summarize':
      handleSummarize(data);
      break;
    case 'rewrite':
      handleRewrite(data);
      break;
    case 'chat':
      handleChat(data);
      break;
    case 'cancel':
      jobs.get(data.id)?.abort();
      break;
    case 'dispose':
      handleDispose();
      break;
    default:
      break;
  }
});
