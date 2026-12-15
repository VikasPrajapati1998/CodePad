(() => {
  /*
   * Markdown Read Mode: a markdown text tab in Read Mode (persist.readOnly) shows a rendered preview in place of the
   * Monaco editor; Edit Mode shows the source as before. The tree comes from shared/markdown.ts and is turned into DOM
   * with createElement and textContent only, never innerHTML. Links are limited to http, https and mailto and open
   * through the window-open handler of main (native confirmation). CSS: markdown-preview.css (body[data-md-preview]).
   * Code blocks are first shown as plain text and then coloured by Monaco's `colorize` (only spans with a class are
   * rebuilt from its HTML). ```mermaid blocks are rendered to SVG by the lazily loaded mermaid library (securityLevel
   * 'strict', no network); the SVG is parsed with DOMParser and cleaned before it is imported. Results are cached by
   * source and theme, and an async result is dropped when the preview was rendered again in the meantime.
   */
  const RENDER_DELAY_MS = 150;
  const MAX_CACHE = 80;
  const MAX_COLORIZE_CHARS = 50000;
  const TAB_SIZE = 4;
  const SAFE_CLASS = /^[\w -]*$/;
  const FORBIDDEN_SVG_ELEMENTS = new Set(['script', 'iframe', 'object', 'embed', 'link', 'meta', 'base']);
  const INLINE_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i;
  const MAX_INLINE_IMAGE_CHARS = 262144;
  const MAX_IMAGES = 60;
  const IMAGE_PROBLEMS: Record<string, string> = {
    denied: 'image outside the allowed folder',
    missing: 'image not found',
    type: 'not a supported image',
    'too-large': 'image too large',
  };
  const NOTE_TRUNCATED = 'The preview shows only the first part of this large file. Switch to Edit Mode to see all of it.';

  /** Code blocks and diagrams found while building the DOM; they are enhanced after the plain page is shown. */
  interface Enhancements {
    code: { element: HTMLElement; lang: string; text: string }[];
    diagrams: { host: HTMLElement; source: string }[];
  }

  function remember<V>(cache: Map<string, V>, key: string, value: V): void {
    cache.set(key, value);
    if (cache.size > MAX_CACHE) {
      const oldest = cache.keys().next();
      if (!oldest.done) {
        cache.delete(oldest.value);
      }
    }
  }

  /** Rebuilds Monaco's colorized HTML as text nodes and class-only spans; every other markup is dropped. */
  function colorizedNodes(parent: Node, source: Node): void {
    source.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        parent.appendChild(document.createTextNode((child.textContent ?? '').replace(/\u00a0/g, ' ')));
      } else if (child instanceof HTMLBRElement) {
        parent.appendChild(document.createTextNode('\n'));
      } else if (child instanceof HTMLSpanElement) {
        const span = document.createElement('span');
        if (SAFE_CLASS.test(child.className)) {
          span.className = child.className;
        }
        colorizedNodes(span, child);
        parent.appendChild(span);
      }
    });
  }

  function applyColorized(code: HTMLElement, html: string): void {
    const fragment = document.createDocumentFragment();
    colorizedNodes(fragment, new DOMParser().parseFromString(html, 'text/html').body);
    code.replaceChildren(fragment);
  }

  /** Parses SVG markup (as HTML, so entities such as &nbsp; are fine) and imports a cleaned copy of its <svg> element. */
  function svgFromMarkup(markup: string): SVGElement | null {
    const root = new DOMParser().parseFromString(markup, 'text/html').body.querySelector('svg');
    if (!root) {
      return null;
    }
    const imported = document.importNode(root, true);
    for (const element of [imported, ...imported.querySelectorAll('*')]) {
      if (FORBIDDEN_SVG_ELEMENTS.has(element.localName)) {
        element.remove();
        continue;
      }
      for (const name of element.getAttributeNames()) {
        const value = element.getAttribute(name) ?? '';
        if (name.startsWith('on') || (/^(xlink:)?href$/.test(name) && /^\s*javascript:/i.test(value))) {
          element.removeAttribute(name);
        }
      }
    }
    return imported instanceof SVGElement ? imported : null;
  }

  /** Eight accent colors that mermaid cycles through (pie slices, mind maps, journeys) and the flowchart node outlines use. */
  const DIAGRAM_COLORS = ['#4f8ff7', '#34c38f', '#ef5b7b', '#9b6bff', '#18b8c9', '#5c6bc0', '#8bc34a', '#c2185b'];

  /** Colorful mermaid settings for the app theme (the stock themes render mostly grey). */
  function mermaidLook(kind: 'light' | 'dark'): { theme: 'base'; themeVariables: Record<string, string>; themeCSS: string } {
    const dark = kind === 'dark';
    // Colorless background; components get light tints of the palette, sub-diagram (cluster) boxes faded silver.
    const silver = dark ? '#3a3f47' : '#eceff3';
    const text = dark ? '#f0f3f8' : '#1f2933';
    const variables: Record<string, string> = {
      darkMode: dark ? 'true' : 'false',
      background: 'transparent',
      primaryColor: dark ? '#2f4f86' : '#dbe8ff',
      primaryBorderColor: dark ? '#6ea0ff' : '#4f8ff7',
      primaryTextColor: text,
      secondaryColor: dark ? '#245f4a' : '#d7f5e8',
      secondaryBorderColor: dark ? '#4fd1a0' : '#34c38f',
      secondaryTextColor: text,
      tertiaryColor: silver,
      tertiaryBorderColor: dark ? '#9fb3d1' : '#9aa5b5',
      tertiaryTextColor: text,
      lineColor: dark ? '#9fb3d1' : '#5b6b82',
      textColor: text,
      noteBkgColor: silver,
      noteTextColor: text,
      noteBorderColor: dark ? '#9fb3d1' : '#9aa5b5',
      pieOuterStrokeColor: 'transparent',
      pieTitleTextColor: text,
      pieSectionTextColor: '#ffffff',
      pieLegendTextColor: text,
    };
    DIAGRAM_COLORS.forEach((color, index) => {
      variables[`cScale${index}`] = color;
      variables[`pie${index + 1}`] = color;
      variables[`git${index}`] = color;
    });
    // Flowchart and state nodes would all share the primary color; give neighbours different light tints and outlines.
    const fills = DIAGRAM_COLORS.map((color, index) => {
      const shapes = [`.node:nth-of-type(${DIAGRAM_COLORS.length}n+${index + 1})`];
      return `${shapes[0]} rect, ${shapes[0]} polygon, ${shapes[0]} circle, ${shapes[0]} ellipse, ${shapes[0]} path { fill: ${color}${dark ? '55' : '38'}; stroke: ${color}; }`;
    });
    return { theme: 'base', themeVariables: variables, themeCSS: fills.join('\n') };
  }

  function appendInline(nodes: readonly CodePadMdInline[], parent: Node): void {
    for (const node of nodes) {
      switch (node.type) {
        case 'text':
          parent.appendChild(document.createTextNode(node.value));
          break;
        case 'em':
        case 'strong':
        case 'del': {
          const element = document.createElement(node.type);
          appendInline(node.children, element);
          parent.appendChild(element);
          break;
        }
        case 'code': {
          const code = document.createElement('code');
          code.textContent = node.value;
          parent.appendChild(code);
          break;
        }
        case 'link': {
          const href = CodePadMarkdown.safeHref(node.href);
          if (href === null) {
            appendInline(node.children, parent);
            break;
          }
          const anchor = document.createElement('a');
          anchor.href = href;
          anchor.rel = 'noreferrer noopener';
          anchor.target = '_blank';
          anchor.title = href;
          appendInline(node.children, anchor);
          parent.appendChild(anchor);
          break;
        }
        case 'image': {
          // The alt text stands in until loadImages() has decided what may be shown for the target.
          const holder = document.createElement('span');
          holder.className = 'cp-md-image';
          holder.dataset.src = node.src;
          holder.textContent = node.alt;
          parent.appendChild(holder);
          break;
        }
        case 'br':
          parent.appendChild(document.createElement('br'));
          break;
      }
    }
  }

  function tableCell(tag: 'th' | 'td', content: readonly CodePadMdInline[], align: CodePadMdAlign): HTMLElement {
    const cell = document.createElement(tag);
    if (align !== null) {
      cell.style.textAlign = align;
    }
    appendInline(content, cell);
    return cell;
  }

  function appendBlocks(blocks: readonly CodePadMdBlock[], parent: Node, found: Enhancements): void {
    for (const block of blocks) {
      switch (block.type) {
        case 'heading': {
          const heading = document.createElement(`h${Math.min(Math.max(block.level, 1), 6)}`);
          appendInline(block.children, heading);
          parent.appendChild(heading);
          break;
        }
        case 'paragraph': {
          const paragraph = document.createElement('p');
          appendInline(block.children, paragraph);
          parent.appendChild(paragraph);
          break;
        }
        case 'code': {
          const pre = document.createElement('pre');
          const code = document.createElement('code');
          code.textContent = block.value;
          if (block.lang !== '') {
            pre.dataset.lang = block.lang;
          }
          pre.appendChild(code);
          if (block.lang.toLowerCase() === 'mermaid') {
            const host = document.createElement('div');
            host.className = 'cp-md-diagram';
            host.appendChild(pre);
            parent.appendChild(host);
            found.diagrams.push({ host, source: block.value });
            break;
          }
          parent.appendChild(pre);
          found.code.push({ element: code, lang: block.lang, text: block.value });
          break;
        }
        case 'quote': {
          const quote = document.createElement('blockquote');
          appendBlocks(block.children, quote, found);
          parent.appendChild(quote);
          break;
        }
        case 'list': {
          const list = block.ordered ? document.createElement('ol') : document.createElement('ul');
          if (list instanceof HTMLOListElement && block.start !== 1) {
            list.start = block.start;
          }
          for (const item of block.items) {
            const entry = document.createElement('li');
            if (item.checked !== null) {
              const box = document.createElement('input');
              box.type = 'checkbox';
              box.checked = item.checked;
              box.disabled = true;
              entry.className = 'cp-md-task';
              entry.appendChild(box);
            }
            appendBlocks(item.children, entry, found);
            list.appendChild(entry);
          }
          parent.appendChild(list);
          break;
        }
        case 'table': {
          const wrap = document.createElement('div');
          wrap.className = 'cp-md-table-wrap';
          const table = document.createElement('table');
          const headRow = table.createTHead().insertRow();
          block.header.forEach((cell, column) => headRow.appendChild(tableCell('th', cell, block.align[column])));
          const body = table.createTBody();
          for (const row of block.rows) {
            const bodyRow = body.insertRow();
            row.forEach((cell, column) => bodyRow.appendChild(tableCell('td', cell, block.align[column])));
          }
          wrap.appendChild(table);
          parent.appendChild(wrap);
          break;
        }
        case 'rule':
          parent.appendChild(document.createElement('hr'));
          break;
      }
    }
  }

  CodePadFeatures.register('markdown-preview', {
    init(ctx) {
      const editorEl = document.getElementById('editor');
      if (!editorEl) {
        throw new Error('The editor container is missing.');
      }
      const preview = document.createElement('div');
      preview.id = 'md-preview';
      preview.tabIndex = 0;
      preview.setAttribute('role', 'document');
      preview.setAttribute('aria-label', 'Markdown preview');
      editorEl.after(preview);

      // Pinch / Ctrl+wheel scales the preview content only (CSS zoom on the preview element).
      let previewZoom = 1;
      CodePadViewZoom.bind(preview, (factor) => {
        previewZoom = CodePadViewZoom.clampZoom(previewZoom * factor);
        preview.style.zoom = String(previewZoom);
        ctx.status.set(`Zoom: ${Math.round(previewZoom * 100)}%`);
      });

      /** The tab whose preview is on screen. */
      let shown: CodePadTextTab | null = null;
      /** The tab whose model is being watched for content and language changes. */
      let tracked: { tab: CodePadTextTab; subscriptions: monaco.IDisposable[] } | null = null;
      let timer: number | undefined;
      const scrolls = new WeakMap<CodePadTab, number>();

      const wanted = (tab: CodePadTab | null): tab is CodePadTextTab =>
        tab !== null
        && tab.kind === 'text'
        && tab.persist.readOnly
        && !tab.model.isDisposed()
        && tab.model.getLanguageId() === 'markdown'
        && !ctx.large.isLarge(tab);

      /** Large Markdown tabs are never rendered; the note is shown once per tab. */
      const largeNoted = new WeakSet<CodePadTab>();
      function noteLarge(tab: CodePadTab | null): void {
        if (tab !== null && tab.kind === 'text' && tab.persist.readOnly && ctx.large.isLarge(tab) && !largeNoted.has(tab) && tab.model.getLanguageId() === 'markdown') {
          largeNoted.add(tab);
          ctx.status.set('Markdown preview is off for large files.');
        }
      }

      /** Bumped by every render; async results of an older render are ignored. */
      let generation = 0;
      const colorCache = new Map<string, string>();
      const svgCache = new Map<string, string>();
      let mermaidQueue: Promise<void> = Promise.resolve();
      let mermaidCounter = 0;

      const themeKind = (): 'light' | 'dark' => ctx.themes.kindOf(ctx.themes.current());

      function colorizeBlocks(blocks: Enhancements['code'], isCurrent: () => boolean): void {
        const languages = ctx.monaco.languages.getLanguages();
        const theme = ctx.themes.current();
        for (const { element, lang, text } of blocks) {
          const languageId = CodePadMarkdown.fenceLanguage(lang, languages);
          if (languageId === null || text.length > MAX_COLORIZE_CHARS) {
            continue;
          }
          const key = `${theme}\0${languageId}\0${text}`;
          const cached = colorCache.get(key);
          if (cached !== undefined) {
            applyColorized(element, cached);
            continue;
          }
          ctx.monaco.editor.colorize(text, languageId, { tabSize: TAB_SIZE }).then(
            (html) => {
              remember(colorCache, key, html);
              if (isCurrent() && element.isConnected) {
                applyColorized(element, html);
              }
            },
            () => undefined,
          );
        }
      }

      function showDiagramError(host: HTMLElement, message: string): void {
        const note = document.createElement('p');
        note.className = 'cp-md-note cp-md-diagram-error';
        note.textContent = message;
        host.prepend(note);
      }

      async function renderDiagram(host: HTMLElement, source: string, mermaid: MermaidModule): Promise<void> {
        const id = `cp-mermaid-${(mermaidCounter += 1)}`;
        try {
          mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', ...mermaidLook(themeKind()) });
          const { svg } = await mermaid.render(id, source);
          remember(svgCache, `${themeKind()}\0${source}`, svg);
          const element = svgFromMarkup(svg);
          if (element && host.isConnected) {
            host.replaceChildren(element);
          }
        } catch (error) {
          if (host.isConnected) {
            const reason = (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 200);
            showDiagramError(host, `Diagram error: ${reason}`);
          }
        } finally {
          document.getElementById(id)?.remove();
          document.getElementById(`d${id}`)?.remove();
        }
      }

      function renderDiagrams(diagrams: Enhancements['diagrams'], isCurrent: () => boolean): void {
        const pending: Enhancements['diagrams'] = [];
        for (const diagram of diagrams) {
          const cached = svgCache.get(`${themeKind()}\0${diagram.source}`);
          const element = cached === undefined ? null : svgFromMarkup(cached);
          if (element) {
            diagram.host.replaceChildren(element);
          } else {
            pending.push(diagram);
          }
        }
        if (pending.length === 0) {
          return;
        }
        mermaidQueue = mermaidQueue.then(async () => {
          if (!isCurrent()) {
            return;
          }
          let mermaid: MermaidModule;
          try {
            mermaid = await ctx.libs.load('mermaid');
          } catch {
            pending.forEach(({ host }) => showDiagramError(host, 'Diagram error: the diagram library could not be loaded.'));
            return;
          }
          for (const { host, source } of pending) {
            if (!isCurrent()) {
              return;
            }
            await renderDiagram(host, source, mermaid);
          }
        });
      }

      /** Puts a collapsible list of the headings at the top; a click scrolls the preview to that heading. */
      function insertContents(host: HTMLElement): void {
        const headings = [...host.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')];
        if (headings.length < 2) {
          return;
        }
        const top = Math.min(...headings.map((heading) => Number(heading.tagName.slice(1))));
        const details = document.createElement('details');
        details.className = 'cp-md-toc';
        details.open = true;
        const summary = document.createElement('summary');
        summary.textContent = 'Contents';
        details.appendChild(summary);
        const list = document.createElement('ul');
        for (const heading of headings) {
          const level = Number(heading.tagName.slice(1));
          const label = (heading.textContent ?? '').trim();
          if (label === '') {
            continue;
          }
          const item = document.createElement('li');
          item.style.paddingLeft = `${(level - top) * 14}px`;
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = label;
          button.dataset.level = String(level);
          button.addEventListener('click', () => heading.scrollIntoView({ block: 'start' }));
          item.appendChild(button);
          list.appendChild(item);
        }
        details.appendChild(list);
        host.prepend(details);
      }

      /** Shows a loaded image in place of its alt-text holder; a decode failure turns into the broken placeholder. */
      function showImage(holder: HTMLElement, dataUrl: string): void {
        const alt = holder.textContent ?? '';
        const image = document.createElement('img');
        image.className = 'cp-md-img';
        image.alt = alt;
        image.addEventListener('error', () => markBroken(image, alt, 'image could not be shown'), { once: true });
        image.src = dataUrl;
        holder.replaceWith(image);
      }

      function markBroken(target: HTMLElement, alt: string, reason: string): void {
        const holder = document.createElement('span');
        holder.className = 'cp-md-image cp-md-image-broken';
        holder.textContent = alt === '' ? `[${reason}]` : `${alt} [${reason}]`;
        target.replaceWith(holder);
      }

      /**
       * Decides, for each image of the page, what may be shown. data: PNG/JPEG/GIF/WebP of limited size are used as
       * they are; http(s) targets are never fetched; every other target goes to main (`md:image`), which resolves it
       * against the markdown file and answers with a data: URL or a fixed code.
       */
      async function loadImages(host: HTMLElement, markdownPath: string | null, isCurrent: () => boolean): Promise<void> {
        const holders = [...host.querySelectorAll<HTMLElement>('.cp-md-image[data-src]')].slice(0, MAX_IMAGES);
        for (const holder of holders) {
          const src = holder.dataset.src ?? '';
          const alt = holder.textContent ?? '';
          if (/^https?:/i.test(src)) {
            holder.textContent = alt === '' ? '[remote image not loaded]' : `${alt} [remote image not loaded]`;
          } else if (/^data:/i.test(src)) {
            if (src.length <= MAX_INLINE_IMAGE_CHARS && INLINE_IMAGE.test(src)) {
              showImage(holder, src);
            } else {
              markBroken(holder, alt, 'unsupported or too large inline image');
            }
          } else if (markdownPath === null) {
            markBroken(holder, alt, 'save the file to show relative images');
          } else {
            let result: CpMdImageResult;
            try {
              result = await window.codepad.mdImage(markdownPath, src);
            } catch {
              result = { ok: false, code: 'unreadable' };
            }
            if (!isCurrent() || !holder.isConnected) {
              return;
            }
            if (result.ok) {
              showImage(holder, result.dataUrl);
            } else {
              markBroken(holder, alt, IMAGE_PROBLEMS[result.code] ?? 'image not loaded');
            }
          }
        }
      }

      function render(tab: CodePadTextTab, scrollTop: number): void {
        const source = tab.model.getValue();
        const fragment = document.createDocumentFragment();
        const found: Enhancements = { code: [], diagrams: [] };
        appendBlocks(CodePadMarkdown.parse(source), fragment, found);
        if (source.length > CodePadMarkdown.MAX_INPUT) {
          const note = document.createElement('p');
          note.className = 'cp-md-note';
          note.textContent = NOTE_TRUNCATED;
          fragment.appendChild(note);
        }
        preview.dataset.kind = themeKind();
        preview.replaceChildren(fragment);
        insertContents(preview);
        preview.scrollTop = scrollTop;
        generation += 1;
        const current = generation;
        const isCurrent = (): boolean => current === generation;
        colorizeBlocks(found.code, isCurrent);
        renderDiagrams(found.diagrams, isCurrent);
        loadImages(preview, tab.path, isCurrent).catch(() => undefined);
      }

      /** Renders a piece of Markdown into any element with the same look as the preview (used by the Map's detail card). */
      let embedGeneration = 0;
      function renderInto(host: HTMLElement, source: string, markdownPath: string | null): void {
        const fragment = document.createDocumentFragment();
        const found: Enhancements = { code: [], diagrams: [] };
        appendBlocks(CodePadMarkdown.parse(source), fragment, found);
        host.classList.add('cp-md-embed');
        host.dataset.kind = themeKind();
        host.replaceChildren(fragment);
        embedGeneration += 1;
        const current = embedGeneration;
        const isCurrent = (): boolean => current === embedGeneration && host.isConnected;
        colorizeBlocks(found.code, isCurrent);
        renderDiagrams(found.diagrams, isCurrent);
        loadImages(host, markdownPath, isCurrent).catch(() => undefined);
      }
      window.CodePadMarkdownView = Object.freeze({ renderInto });

      /** Shows, refreshes or hides the preview according to the active tab and its mode. */
      function update(): void {
        const tab = ctx.tabs.active();
        if (shown && shown !== tab) {
          scrolls.set(shown, preview.scrollTop);
        }
        noteLarge(tab);
        if (wanted(tab)) {
          render(tab, shown === tab ? preview.scrollTop : (scrolls.get(tab) ?? 0));
          shown = tab;
          document.body.dataset.mdPreview = 'on';
        } else if (shown) {
          shown = null;
          delete document.body.dataset.mdPreview;
          preview.replaceChildren();
          ctx.editor.layout();
        }
      }

      function schedule(): void {
        window.clearTimeout(timer);
        timer = window.setTimeout(update, RENDER_DELAY_MS);
      }

      /** Follows the content and language of the active text tab. */
      function track(tab: CodePadTab | null): void {
        const target = tab !== null && tab.kind === 'text' ? tab : null;
        if (tracked && tracked.tab === target) {
          return;
        }
        tracked?.subscriptions.forEach((subscription) => subscription.dispose());
        tracked = target
          ? { tab: target, subscriptions: [target.model.onDidChangeContent(schedule), target.model.onDidChangeLanguage(schedule)] }
          : null;
      }

      function refresh(): void {
        window.clearTimeout(timer);
        track(ctx.tabs.active());
        update();
      }

      ctx.events.on('tab:activated', refresh);
      ctx.events.on('tab:modeChanged', refresh);
      ctx.events.on('theme:changed', refresh);
      refresh();
    },
  });
})();
