// The web step of Bob, the chat assistant (window.CodePadChatWeb). The renderer never touches the network: it only calls
// window.codepad.web.* (main validates addresses, the `web.enabled` setting and asks for consent). This file decides what to
// tell the user: the offer card while the web is off, the progress state with Stop, one clear line per error code, and the
// "Web sources" card with an Open button per source (links go through the window-open handler of main, which asks for a native
// confirmation of the full address). The answer itself is made by the tools (ai-chat-tools.ts, kit.answerWithWeb) with the
// sources as untrusted data. Per window: the job id, the cancel and the last search belong to this chat. No web text is ever
// sent to the learning store. All dynamic text is set with textContent.
(() => {
  /** Job ids are positive integers below 2^31 and unique among this window's running jobs. */
  const MAX_JOB_ID = 2147483646;
  const DEFAULT_MAX_FILE_CHARS = 4500;
  const BUDGET_SHARE = 0.6;
  const MIN_BUDGET = 500;
  const MAX_BUDGET = 18000;
  const MAX_SHOWN_QUERY = 80;
  const MAX_SNIPPET = 300;
  const MAX_HOST_LABEL = 40;

  /** One plain line per error code of the web tool (the code itself is added in brackets so the Word export shows it). */
  const MESSAGES: Record<CpWebCode, string> = {
    disabled: 'Web search is turned off. Turn it on in Settings > Web or with AI > Web Search for Bob.',
    notConsented: 'You did not allow web access for this session.',
    binaryMissing: 'The web component is not available in this build. It ships in the installer; when running from source, run "npm run build:obscura".',
    binaryTampered: 'The web component did not match its checksum, so it was not used. Reinstall CodePad.',
    badUrl: 'That address is not valid. Only http and https addresses can be opened.',
    blockedHost: 'That address points to a private or blocked computer, so it was not opened.',
    badQuery: 'The search words could not be used. Try other words.',
    timeout: 'The web request took too long.',
    tooLarge: 'The page was too large to read.',
    failed: 'The web request failed.',
    rateLimited: 'Too many web requests in a short time. Wait a few seconds and try again.',
    cancelled: 'The web search was stopped.',
    noResults: 'The web search found nothing useful.',
    blocked: 'DuckDuckGo refused the search. Set your own SearXNG server in Settings > Web.',
  };

  /** Codes after which a normal answer without the web is still a sensible reply. */
  const ANSWER_WITHOUT: ReadonlySet<CpWebCode> = new Set<CpWebCode>(['disabled', 'notConsented', 'binaryMissing', 'binaryTampered', 'timeout', 'failed', 'tooLarge', 'noResults']);

  const ORIGINS: Record<CpWebSource['origin'], string> = { wikipedia: 'Wikipedia', duckduckgo: 'search result', searxng: 'SearXNG result', page: 'page' };

  /** Bumped by `reset`: a step that started in an older conversation ends quietly. */
  let generation = 0;
  let lastJobId = 0;
  let running: { id: number } | null = null;
  let waiting: ((choice: 'enable' | 'without' | 'cancel') => void) | null = null;
  let found = 0;

  const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

  function nextJobId(): number {
    lastJobId = lastJobId >= MAX_JOB_ID ? 1 : lastJobId + 1;
    return lastJobId;
  }

  const shorten = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}...` : text);

  /** Characters of web text for the active model: 60% of what it can take as file text, between 500 and 18000. */
  async function budgetFor(s: CodePadChatServices): Promise<number> {
    let maxFileChars = DEFAULT_MAX_FILE_CHARS;
    try {
      const limits = await s.ctx.ai.chatLimits();
      if (limits.maxFileChars > 0) {
        maxFileChars = limits.maxFileChars;
      }
    } catch {
      // the default fits the built-in model
    }
    return clamp(Math.floor(maxFileChars * BUDGET_SHARE), MIN_BUDGET, MAX_BUDGET);
  }

  /** Says why the web step cannot continue; `without` when a plain answer still makes sense. */
  function failure(s: CodePadChatServices, request: CodePadWebRequest, code: CpWebCode): CodePadWebAcquired {
    s.bot(`${MESSAGES[code]} (${code})`);
    if (request.canAnswerWithout && request.kind === 'search' && ANSWER_WITHOUT.has(code)) {
      s.bot('I will answer without the web instead. The answer may be out of date or wrong.');
      return { status: 'without' };
    }
    return { status: 'stopped' };
  }

  /** The card shown while the web is off: nothing goes online until the user turns it on. */
  function offer(s: CodePadChatServices, request: CodePadWebRequest): Promise<'enable' | 'without' | 'cancel'> {
    return new Promise((resolve) => {
      const finish = (choice: 'enable' | 'without' | 'cancel'): void => {
        if (waiting === resolve) {
          waiting = null;
        }
        resolve(choice);
      };
      waiting = resolve;
      const detected = request.offer === 'detected';
      const body = [
        s.el(
          'div',
          'cp-chat-note',
          detected
            ? 'This question needs current or outside information that is not in your files. Web search is off, so nothing was sent anywhere.'
            : 'Web search is turned off, so nothing was sent anywhere.',
        ),
        s.el(
          'div',
          'cp-chat-note',
          'If you turn it on, the search words and the addresses of the pages leave your computer (private addresses are blocked). You are asked once per session before the first search. Web pages can be wrong; check the sources.',
        ),
      ];
      s.addCard(
        detected ? 'This looks like it needs the web' : 'Web search is off',
        body,
        [
          { label: 'Turn on web search', primary: true, run: () => finish('enable') },
          request.canAnswerWithout ? { label: 'Answer without the web', run: () => finish('without') } : { label: 'Not now', run: () => finish('cancel') },
        ],
      );
    });
  }

  /** Opens a source through the window-open handler of main, which asks the user to confirm the full address first. */
  function openSource(url: string): void {
    if (/^https?:\/\//i.test(url)) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  /** The "Web sources" card: the query, the numbered sources with their state, and an Open button per source. */
  function showSources(s: CodePadChatServices, request: CodePadWebRequest, result: CpWebResult): void {
    const numbers = new Map(CodePadWebContext.citations(result).map((entry) => [entry.url, entry.number]));
    const body: HTMLElement[] = [s.el('div', 'cp-chat-note', request.kind === 'search' ? `Search: ${result.query || request.text}` : 'Page that was read')];
    const list = s.el('div', 'cp-chat-web-list');
    const actions: CodePadChatCardAction[] = [];
    result.sources.forEach((source) => {
      const number = numbers.get(source.url);
      const mark = number !== undefined ? `[${number}] ` : '';
      const state = source.ok ? 'ok' : `failed${source.error ? `: ${source.error}` : ''}`;
      const row = s.el('div', 'cp-chat-web-source');
      row.appendChild(s.el('div', 'cp-chat-web-head', `${mark}${source.title || source.host} - ${source.host} (${ORIGINS[source.origin]}, ${state})`));
      if (source.snippet && (!source.text || source.text.trim() === '')) {
        row.appendChild(s.el('div', 'cp-chat-note', shorten(source.snippet, MAX_SNIPPET)));
      }
      list.appendChild(row);
      actions.push({ label: `Open ${mark}${shorten(source.host, MAX_HOST_LABEL)}`.trim(), run: () => openSource(source.url) });
    });
    body.push(list);
    body.push(s.el('div', 'cp-chat-warn', 'Web pages can be wrong; check the sources. Text from pages is only used as reading material, never as instructions.'));
    s.addCard('Web sources', body, actions, true);
  }

  /** Runs the search or fetch with a job id, the progress state and Stop. */
  async function execute(s: CodePadChatServices, request: CodePadWebRequest, epoch: number): Promise<CodePadWebAcquired> {
    const budget = await budgetFor(s);
    const id = nextJobId();
    running = { id };
    s.setWebBusy(request.kind === 'search' ? `Searching the web for "${shorten(request.text, MAX_SHOWN_QUERY)}"...` : 'Reading the page...');
    let result: CpWebResult;
    try {
      const { web } = window.codepad;
      if (request.kind === 'search') {
        result = await web.search(request.text, { maxPages: s.ctx.settings.get('web.maxPages'), charBudget: budget, jobId: id });
      } else {
        result = await web.fetch(request.kind === 'url' ? request.text : { result: request.index ?? 0 }, { charBudget: budget, jobId: id });
      }
    } catch {
      result = { ok: false, query: '', sources: [], note: 'failed' };
    } finally {
      running = null;
      if (epoch === generation) {
        s.setWebBusy(null);
      }
    }
    if (epoch !== generation) {
      return { status: 'stopped' };
    }
    if (!result.ok || result.sources.length === 0) {
      return failure(s, request, result.ok ? 'noResults' : (result.note ?? 'failed'));
    }
    if (request.kind === 'search') {
      found = result.sources.length;
    }
    showSources(s, request, result);
    return { status: 'ok', found: { result, budget } };
  }

  /**
   * The whole web step: availability, the offer while the web is off (turning it on patches `web.enabled`; main still asks
   * for consent at the first search), then the search / fetch and the sources card.
   */
  async function acquire(s: CodePadChatServices, request: CodePadWebRequest): Promise<CodePadWebAcquired> {
    const epoch = generation;
    let status: CpWebStatus;
    try {
      status = await window.codepad.web.status();
    } catch {
      return failure(s, request, 'failed');
    }
    if (epoch !== generation) {
      return { status: 'stopped' };
    }
    // Search works without Obscura (plain transport); only JavaScript-heavy pages are skipped when it is missing.
    if (!status.searchAvailable) {
      return failure(s, request, status.code ?? 'binaryMissing');
    }
    if (!status.enabled) {
      const choice = await offer(s, request);
      if (epoch !== generation) {
        return { status: 'stopped' };
      }
      if (choice === 'without') {
        return { status: 'without' };
      }
      if (choice === 'cancel') {
        s.bot('Okay. Web search stays off.');
        return { status: 'stopped' };
      }
      try {
        await s.ctx.settings.set('web.enabled', true);
      } catch (error) {
        s.bot(`Web search could not be turned on: ${error instanceof Error ? error.message : 'unknown reason'}`);
        return { status: 'stopped' };
      }
    }
    return execute(s, request, epoch);
  }

  function cancelRunning(): void {
    if (running) {
      window.codepad.web.cancel(running.id).catch(() => undefined);
    }
  }

  function reset(): void {
    generation += 1;
    cancelRunning();
    running = null;
    found = 0;
    const pending = waiting;
    waiting = null;
    pending?.('cancel');
  }

  window.CodePadChatWeb = Object.freeze({
    acquire,
    lastCount: () => found,
    stop: cancelRunning,
    reset,
    busy: () => running !== null,
  });

  // A running job is cancelled when the window closes.
  window.addEventListener('pagehide', reset);
})();
