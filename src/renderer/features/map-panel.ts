(() => {
  /*
   * Map: a left sidebar panel with a mind map of the active text document (headings, list items, keys, declarations,
   * columns; see shared/mindMap.ts). Entirely local and deterministic: no AI, no network. The map is an SVG built with
   * createElementNS and textContent only; the colours are written as attributes (read from the theme variables) so an
   * exported SVG/PNG looks like the panel. The panel only reads the document: clicking a node reveals its line in the
   * editor. Per-tab collapsed branches and view are kept in WeakMaps. CSS: map-panel.css.
   */
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const REFRESH_DELAY_MS = 400;
  const NODE_H = 28;
  const V_GAP = 10;
  const H_GAP = 56;
  const PAD_X = 14;
  const CHAR_W = 6.6;
  const MIN_W = 48;
  const MAX_W = 340;
  const CHEVRON_R = 8;
  const MIN_ZOOM = 0.15;
  const MAX_ZOOM = 3;
  const ZOOM_STEP = 1.2;
  const FIT_MARGIN = 24;
  const EXPORT_MAX_PX = 8192;
  const DRAG_THRESHOLD = 4;
  /** Maps with more nodes than this start with the deeper branches collapsed. */
  const COLLAPSE_ABOVE_NODES = 120;
  const HUES = [210, 150, 30, 280, 0, 175, 50, 330];
  const FONT = "'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif";

  const NOTE_NO_TEXT = 'Open a text file to see its map.';
  const NOTE_LARGE = 'The map is not available for large files.';
  const NOTE_EMPTY = 'Nothing to map in this document.';

  /** A node with its place in the layout. `x` is the left edge and `y` the vertical centre. */
  interface Placed {
    node: CodePadMindMapNode;
    parent: Placed | null;
    children: Placed[];
    /** 1 right of the root, -1 left of it, 0 the root itself. */
    side: -1 | 0 | 1;
    depth: number;
    branch: number;
    x: number;
    y: number;
    w: number;
    hasChildren: boolean;
    collapsed: boolean;
    group: SVGGElement | null;
    rect: SVGRectElement | null;
  }

  interface MapView {
    tx: number;
    ty: number;
    scale: number;
  }

  interface TabMapState {
    collapsed: Set<string>;
    selected: string | null;
    view: MapView | null;
  }

  interface MapTheme {
    dark: boolean;
    bg: string;
    fg: string;
    accent: string;
  }

  function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
    const element = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) {
      element.setAttribute(name, String(value));
    }
    return element;
  }

  function luminance(color: string): number {
    let red = 0;
    let green = 0;
    let blue = 0;
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
    if (hex) {
      const digits = hex[1].length === 3 ? hex[1].replace(/./g, (digit) => digit + digit) : hex[1];
      red = parseInt(digits.slice(0, 2), 16);
      green = parseInt(digits.slice(2, 4), 16);
      blue = parseInt(digits.slice(4, 6), 16);
    } else {
      const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(color);
      if (rgb) {
        red = Number(rgb[1]);
        green = Number(rgb[2]);
        blue = Number(rgb[3]);
      }
    }
    return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
  }

  function readTheme(): MapTheme {
    const style = getComputedStyle(document.documentElement);
    const read = (name: string, fallback: string): string => style.getPropertyValue(name).trim() || fallback;
    const bg = read('--bg', '#1e1e1e');
    return { dark: luminance(bg) < 0.5, bg, fg: read('--fg', '#cccccc'), accent: read('--accent', '#0e639c') };
  }

  const pillWidth = (text: string, depth: number): number =>
    Math.min(MAX_W, Math.max(MIN_W, Math.ceil(text.length * CHAR_W * (depth === 0 ? 1.1 : 1)) + 2 * PAD_X));

  const maxChars = (): number => Math.floor((MAX_W - 2 * PAD_X) / CHAR_W);

  const shown = (label: string): string => (label.length > maxChars() ? `${label.slice(0, maxChars() - 1)}…` : label);

  /** Number of rows a node takes while its collapsed branches are hidden. */
  function weight(node: CodePadMindMapNode, depth: number, collapsed: ReadonlySet<string>): number {
    if (node.children.length === 0 || (depth > 0 && collapsed.has(node.id))) {
      return 1;
    }
    return node.children.reduce((sum, child) => sum + weight(child, depth + 1, collapsed), 0);
  }

  function build(
    node: CodePadMindMapNode,
    parent: Placed | null,
    side: -1 | 0 | 1,
    depth: number,
    branch: number,
    collapsed: ReadonlySet<string>,
  ): Placed {
    const w = pillWidth(shown(node.label), depth);
    const hasChildren = node.children.length > 0;
    const isCollapsed = hasChildren && depth > 0 && collapsed.has(node.id);
    let x = -w / 2;
    if (parent) {
      x = side === 1 ? parent.x + parent.w + H_GAP : parent.x - H_GAP - w;
    }
    const placed: Placed = { node, parent, children: [], side, depth, branch, x, y: 0, w, hasChildren, collapsed: isCollapsed, group: null, rect: null };
    if (hasChildren && !isCollapsed) {
      if (depth === 0) {
        const weights = node.children.map((child) => weight(child, 1, collapsed));
        const total = weights.reduce((sum, value) => sum + value, 0);
        let running = 0;
        node.children.forEach((child, index) => {
          const childSide = running + weights[index] / 2 <= total / 2 ? 1 : -1;
          running += weights[index];
          placed.children.push(build(child, placed, childSide, 1, index, collapsed));
        });
      } else {
        node.children.forEach((child) => placed.children.push(build(child, placed, side, depth + 1, branch, collapsed)));
      }
    }
    return placed;
  }

  function span(group: readonly Placed[]): number {
    return group.reduce((sum, item) => sum + subtreeHeight(item), 0) + V_GAP * Math.max(0, group.length - 1);
  }

  function subtreeHeight(item: Placed): number {
    return item.children.length === 0 ? NODE_H : Math.max(NODE_H, span(item.children));
  }

  /** Sets `y` of the items (a sibling group) and everything below them, starting at `top`. */
  function arrange(group: readonly Placed[], top: number): void {
    let cursor = top;
    for (const item of group) {
      const height = subtreeHeight(item);
      if (item.children.length === 0) {
        item.y = cursor + height / 2;
      } else {
        arrange(item.children, cursor + (height - span(item.children)) / 2);
        item.y = (item.children[0].y + item.children[item.children.length - 1].y) / 2;
      }
      cursor += height + V_GAP;
    }
  }

  function flatten(item: Placed, into: Placed[]): Placed[] {
    into.push(item);
    item.children.forEach((child) => flatten(child, into));
    return into;
  }

  /** Ids of the nodes that should start collapsed in a big map: everything with children from the third level on. */
  function seedCollapsed(tree: CodePadMindMapNode): Set<string> {
    const collapsed = new Set<string>();
    let count = 0;
    const more = new Set<string>();
    const walk = (node: CodePadMindMapNode, depth: number, mark: boolean): void => {
      count += 1;
      if (node.more === true) {
        more.add(node.id);
      } else if (mark && depth >= 2 && node.children.length > 0) {
        collapsed.add(node.id);
      }
      node.children.forEach((child) => walk(child, depth + 1, mark));
    };
    walk(tree, 0, true);
    // "+N more" nodes always start closed so the map stays readable; a click opens them.
    const result = count > COLLAPSE_ABOVE_NODES ? collapsed : new Set<string>();
    more.forEach((id) => result.add(id));
    return result;
  }

  function branchColors(theme: MapTheme, branch: number): { fill: string; stroke: string; line: string } {
    const hue = HUES[branch % HUES.length];
    return theme.dark
      ? { fill: `hsl(${hue}, 40%, 26%)`, stroke: `hsl(${hue}, 55%, 55%)`, line: `hsl(${hue}, 50%, 52%)` }
      : { fill: `hsl(${hue}, 75%, 90%)`, stroke: `hsl(${hue}, 50%, 45%)`, line: `hsl(${hue}, 50%, 52%)` };
  }

  function createPanel(container: HTMLElement, ctx: CodePadCtx): CodePadPanelInstance {
    const root = document.createElement('div');
    root.className = 'cp-map';

    const bar = document.createElement('div');
    bar.className = 'cp-map-bar';
    const filter = document.createElement('input');
    filter.type = 'text';
    filter.className = 'cp-map-filter';
    filter.placeholder = 'Find in map';
    filter.setAttribute('aria-label', 'Find in map');
    const buttons = document.createElement('div');
    buttons.className = 'cp-map-buttons';
    buttons.setAttribute('role', 'toolbar');
    buttons.setAttribute('aria-label', 'Map actions');
    bar.append(filter, buttons);

    const note = document.createElement('div');
    note.className = 'cp-map-note';
    note.setAttribute('role', 'status');

    const stage = document.createElement('div');
    stage.className = 'cp-map-stage';
    const svg = svgEl('svg', { class: 'cp-map-svg', tabindex: 0, role: 'tree', 'aria-label': 'Mind map' });
    const viewport = svgEl('g', { 'data-viewport': '1' });
    const edgeLayer = svgEl('g');
    const nodeLayer = svgEl('g');
    viewport.append(edgeLayer, nodeLayer);
    svg.appendChild(viewport);
    stage.appendChild(svg);
    root.append(bar, note, stage);
    container.appendChild(root);

    // ---- full text of a point (double click) ---------------------------------------------------------------
    const detail = document.createElement('div');
    detail.className = 'cp-map-detail';
    detail.hidden = true;
    const detailCard = document.createElement('div');
    detailCard.className = 'cp-map-detail-card';
    detailCard.setAttribute('role', 'dialog');
    detailCard.setAttribute('aria-modal', 'true');
    const detailHead = document.createElement('div');
    detailHead.className = 'cp-map-detail-head';
    const detailTitle = document.createElement('div');
    detailTitle.className = 'cp-map-detail-title';
    const detailX = document.createElement('button');
    detailX.type = 'button';
    detailX.className = 'cp-map-detail-x';
    detailX.textContent = '\u00d7';
    detailX.title = 'Close';
    detailX.setAttribute('aria-label', 'Close');
    detailHead.append(detailTitle, detailX);
    const detailBody = document.createElement('div');
    detailBody.className = 'cp-map-detail-body';
    const detailButtons = document.createElement('div');
    detailButtons.className = 'cp-map-buttons';
    const detailCopy = document.createElement('button');
    detailCopy.type = 'button';
    detailCopy.className = 'cp-map-button';
    detailCopy.textContent = 'Copy';
    const detailClose = document.createElement('button');
    detailClose.type = 'button';
    detailClose.className = 'cp-map-button';
    detailClose.textContent = 'Close';
    detailButtons.append(detailCopy, detailClose);
    detailCard.append(detailHead, detailBody, detailButtons);
    detail.appendChild(detailCard);
    root.appendChild(detail);
    let detailText = '';

    const states = new WeakMap<CodePadTab, TabMapState>();
    let visible = false;
    let timer: number | undefined;
    let mapped: { tab: CodePadTextTab; tree: CodePadMindMapNode; state: TabMapState } | null = null;
    let items: Placed[] = [];
    const byId = new Map<string, Placed>();
    let tracked: { tab: CodePadTextTab; subscriptions: monaco.IDisposable[] } | null = null;
    let view: MapView = { tx: 0, ty: 0, scale: 1 };
    let needle = '';

    // ---- view -----------------------------------------------------------------------------------------------

    function applyView(): void {
      viewport.setAttribute('transform', `translate(${view.tx} ${view.ty}) scale(${view.scale})`);
      if (mapped) {
        mapped.state.view = { ...view };
      }
    }

    function bounds(): { minX: number; minY: number; maxX: number; maxY: number } {
      let minX = 0;
      let minY = 0;
      let maxX = 0;
      let maxY = 0;
      items.forEach((item, index) => {
        const margin = item.hasChildren && item.depth > 0 ? 2 * CHEVRON_R : 0;
        const left = item.x - (item.side === -1 ? margin : 0);
        const right = item.x + item.w + (item.side === 1 ? margin : 0);
        if (index === 0) {
          minX = left;
          maxX = right;
          minY = item.y - NODE_H / 2;
          maxY = item.y + NODE_H / 2;
        } else {
          minX = Math.min(minX, left);
          maxX = Math.max(maxX, right);
          minY = Math.min(minY, item.y - NODE_H / 2);
          maxY = Math.max(maxY, item.y + NODE_H / 2);
        }
      });
      return { minX, minY, maxX, maxY };
    }

    function fit(): void {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      if (items.length === 0 || width === 0 || height === 0) {
        return;
      }
      const box = bounds();
      const boxW = box.maxX - box.minX + 2 * FIT_MARGIN;
      const boxH = box.maxY - box.minY + 2 * FIT_MARGIN;
      const scale = Math.min(1.5, Math.max(MIN_ZOOM, Math.min(width / boxW, height / boxH)));
      view = {
        scale,
        tx: width / 2 - ((box.minX + box.maxX) / 2) * scale,
        ty: height / 2 - ((box.minY + box.maxY) / 2) * scale,
      };
      applyView();
    }

    function zoomAt(factor: number, px: number, py: number): void {
      const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.scale * factor));
      const ratio = scale / view.scale;
      view = { scale, tx: px - (px - view.tx) * ratio, ty: py - (py - view.ty) * ratio };
      applyView();
    }

    function ensureVisible(item: Placed): void {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      const margin = 16;
      const left = item.x * view.scale + view.tx;
      const right = (item.x + item.w) * view.scale + view.tx;
      const top = (item.y - NODE_H / 2) * view.scale + view.ty;
      const bottom = (item.y + NODE_H / 2) * view.scale + view.ty;
      let dx = 0;
      let dy = 0;
      if (left < margin) {
        dx = margin - left;
      } else if (right > width - margin) {
        dx = width - margin - right;
      }
      if (top < margin) {
        dy = margin - top;
      } else if (bottom > height - margin) {
        dy = height - margin - bottom;
      }
      if (dx !== 0 || dy !== 0) {
        view = { ...view, tx: view.tx + dx, ty: view.ty + dy };
        applyView();
      }
    }

    // ---- drawing --------------------------------------------------------------------------------------------

    function showNote(text: string): void {
      note.textContent = text;
      note.hidden = text === '';
    }

    function clearMap(): void {
      edgeLayer.replaceChildren();
      nodeLayer.replaceChildren();
      items = [];
      byId.clear();
      svg.removeAttribute('aria-activedescendant');
    }

    function nodeId(item: Placed): string {
      return `cp-map-${item.node.id}`;
    }

    function drawNode(item: Placed, theme: MapTheme): void {
      const colors = branchColors(theme, item.branch);
      const group = svgEl('g', {
        id: nodeId(item),
        role: 'treeitem',
        'data-node': item.node.id,
        'aria-level': item.depth + 1,
        'aria-selected': 'false',
        'aria-label': item.node.label,
      });
      if (item.hasChildren && item.depth > 0) {
        group.setAttribute('aria-expanded', String(!item.collapsed));
      }
      const tip = document.createElementNS(SVG_NS, 'title');
      tip.textContent = item.node.line > 0 ? `${item.node.label} (line ${item.node.line})` : item.node.label;
      const rect = svgEl('rect', { x: item.x, y: item.y - NODE_H / 2, width: item.w, height: NODE_H, rx: NODE_H / 2 });
      let textFill = theme.fg;
      if (item.depth === 0) {
        rect.setAttribute('fill', theme.accent);
        rect.setAttribute('stroke', theme.accent);
        textFill = '#ffffff';
      } else if (item.depth === 1) {
        rect.setAttribute('fill', colors.fill);
        rect.setAttribute('stroke', colors.stroke);
      } else {
        rect.setAttribute('fill', theme.bg);
        rect.setAttribute('stroke', colors.stroke);
      }
      rect.setAttribute('stroke-width', '1.5');
      const text = svgEl('text', {
        x: item.x + item.w / 2,
        y: item.y,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        'font-size': 12,
        'font-weight': item.depth <= 1 ? 600 : 400,
        fill: textFill,
      });
      text.textContent = shown(item.node.label);
      group.append(tip, rect, text);
      if (item.hasChildren && item.depth > 0) {
        const edge = item.side === 1 ? item.x + item.w : item.x;
        const cx = edge + item.side * CHEVRON_R;
        const chevron = svgEl('g', { 'data-chevron': item.node.id, 'aria-hidden': 'true' });
        const disc = svgEl('circle', { cx, cy: item.y, r: CHEVRON_R, fill: theme.bg, stroke: colors.stroke, 'stroke-width': 1.5 });
        const sign = svgEl('text', {
          x: cx,
          y: item.y,
          'text-anchor': 'middle',
          'dominant-baseline': 'central',
          'font-size': 11,
          fill: theme.fg,
        });
        sign.textContent = item.collapsed ? '+' : '−';
        chevron.append(disc, sign);
        group.appendChild(chevron);
      }
      nodeLayer.appendChild(group);
      item.group = group;
      item.rect = rect;
    }

    function drawEdge(item: Placed, theme: MapTheme): void {
      const parent = item.parent;
      if (!parent) {
        return;
      }
      const startEdge = item.side === 1 ? parent.x + parent.w : parent.x;
      const start = parent.depth > 0 && parent.hasChildren ? startEdge + item.side * 2 * CHEVRON_R : startEdge;
      const end = item.side === 1 ? item.x : item.x + item.w;
      const mid = (start + end) / 2;
      const colors = branchColors(theme, item.branch);
      edgeLayer.appendChild(svgEl('path', {
        d: `M ${start} ${parent.y} C ${mid} ${parent.y}, ${mid} ${item.y}, ${end} ${item.y}`,
        fill: 'none',
        stroke: colors.line,
        'stroke-width': item.depth === 1 ? 2.5 : 1.8,
        'stroke-linecap': 'round',
      }));
    }

    /** Selection, search matches and dimming. */
    function applyMarks(): void {
      const theme = readTheme();
      const selected = mapped ? mapped.state.selected : null;
      const filtering = needle !== '';
      let matches = 0;
      for (const item of items) {
        if (!item.group || !item.rect) {
          continue;
        }
        const isMatch = filtering && item.node.label.toLowerCase().includes(needle);
        const isSelected = item.node.id === selected;
        if (isMatch) {
          matches += 1;
        }
        item.group.setAttribute('aria-selected', String(isSelected));
        item.group.setAttribute('opacity', filtering && !isMatch ? '0.3' : '1');
        if (isSelected) {
          item.rect.setAttribute('stroke', theme.fg);
          item.rect.setAttribute('stroke-width', '3');
        } else if (isMatch) {
          item.rect.setAttribute('stroke', '#f5c518');
          item.rect.setAttribute('stroke-width', '3');
        } else {
          item.rect.setAttribute('stroke', item.depth === 0 ? theme.accent : branchColors(theme, item.branch).stroke);
          item.rect.setAttribute('stroke-width', '1.5');
        }
      }
      if (selected !== null && byId.has(selected)) {
        svg.setAttribute('aria-activedescendant', `cp-map-${selected}`);
      } else {
        svg.removeAttribute('aria-activedescendant');
      }
      if (mapped) {
        showNote(filtering ? `${matches} ${matches === 1 ? 'match' : 'matches'}` : '');
      }
    }

    /** Lays out and draws the current tree; the view is kept. */
    function render(): void {
      clearMap();
      if (!mapped) {
        return;
      }
      const { tree, state } = mapped;
      const theme = readTheme();
      const top = build(tree, null, 0, 0, 0, state.collapsed);
      const right = top.children.filter((child) => child.side === 1);
      const left = top.children.filter((child) => child.side === -1);
      arrange(right, -span(right) / 2);
      arrange(left, -span(left) / 2);
      top.y = 0;
      items = flatten(top, []);
      items.forEach((item) => byId.set(item.node.id, item));
      items.slice(1).forEach((item) => drawEdge(item, theme));
      items.forEach((item) => drawNode(item, theme));
      applyMarks();
    }

    function selectedItem(): Placed | null {
      return mapped && mapped.state.selected !== null ? byId.get(mapped.state.selected) ?? null : null;
    }

    function select(item: Placed): void {
      if (!mapped) {
        return;
      }
      mapped.state.selected = item.node.id;
      applyMarks();
      ensureVisible(item);
    }

    function toggle(item: Placed): void {
      if (!mapped || !item.hasChildren || item.depth === 0) {
        return;
      }
      const { collapsed } = mapped.state;
      if (collapsed.has(item.node.id)) {
        collapsed.delete(item.node.id);
      } else {
        collapsed.add(item.node.id);
      }
      render();
    }

    function setAllCollapsed(collapse: boolean): void {
      if (!mapped) {
        return;
      }
      const { collapsed } = mapped.state;
      collapsed.clear();
      if (collapse) {
        const walk = (node: CodePadMindMapNode, depth: number): void => {
          if (depth >= 1 && node.children.length > 0) {
            collapsed.add(node.id);
          }
          node.children.forEach((child) => walk(child, depth + 1));
        };
        walk(mapped.tree, 0);
      }
      render();
      fit();
    }

    function jump(item: Placed): void {
      const tab = ctx.tabs.active();
      if (!mapped || tab !== mapped.tab || item.node.line < 1) {
        return;
      }
      ctx.tabs.reveal(tab, item.node.line, 1);
      ctx.editor.focus();
    }

    // ---- building the map from the active tab ---------------------------------------------------------------

    function documentText(tab: CodePadTextTab): string {
      const model = tab.model;
      if (model.getValueLength() <= CodePadMindMap.MAX_INPUT) {
        return model.getValue();
      }
      const lastLine = Math.min(model.getLineCount(), CodePadMindMap.MAX_LINES);
      return model.getValueInRange(new ctx.monaco.Range(1, 1, lastLine, model.getLineMaxColumn(lastLine)));
    }

    function refresh(): void {
      window.clearTimeout(timer);
      if (!visible) {
        return;
      }
      const tab = ctx.tabs.active();
      track(tab);
      if (!tab || tab.kind !== 'text' || tab.model.isDisposed()) {
        mapped = null;
        clearMap();
        showNote(NOTE_NO_TEXT);
        return;
      }
      if (ctx.large.isLarge(tab)) {
        mapped = null;
        clearMap();
        showNote(NOTE_LARGE);
        return;
      }
      const tree = CodePadMindMap.build(documentText(tab), tab.model.getLanguageId(), tab.name);
      if (tree.children.length === 0) {
        mapped = null;
        clearMap();
        showNote(NOTE_EMPTY);
        return;
      }
      let state = states.get(tab);
      if (!state) {
        state = { collapsed: seedCollapsed(tree), selected: null, view: null };
        states.set(tab, state);
      }
      mapped = { tab, tree, state };
      showNote('');
      render();
      if (state.view) {
        view = { ...state.view };
        applyView();
      } else {
        fit();
      }
    }

    function schedule(): void {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, REFRESH_DELAY_MS);
    }

    /** Follows the content and language of the active text tab while the panel is visible. */
    function track(tab: CodePadTab | null): void {
      const target = visible && tab !== null && tab.kind === 'text' ? tab : null;
      if (tracked && tracked.tab === target) {
        return;
      }
      tracked?.subscriptions.forEach((subscription) => subscription.dispose());
      tracked = target
        ? { tab: target, subscriptions: [target.model.onDidChangeContent(schedule), target.model.onDidChangeLanguage(schedule)] }
        : null;
    }

    // ---- export ---------------------------------------------------------------------------------------------

    interface ExportImage {
      markup: string;
      width: number;
      height: number;
      baseName: string;
    }

    function exportImage(): ExportImage | null {
      if (!mapped || items.length === 0) {
        return null;
      }
      const theme = readTheme();
      const box = bounds();
      const width = Math.ceil(box.maxX - box.minX + 2 * FIT_MARGIN);
      const height = Math.ceil(box.maxY - box.minY + 2 * FIT_MARGIN);
      const clone = svg.cloneNode(true);
      if (!(clone instanceof SVGSVGElement)) {
        return null;
      }
      ['class', 'tabindex', 'role', 'aria-label', 'aria-activedescendant'].forEach((name) => clone.removeAttribute(name));
      clone.querySelector('g[data-viewport]')?.removeAttribute('transform');
      clone.setAttribute('xmlns', SVG_NS);
      clone.setAttribute('viewBox', `${box.minX - FIT_MARGIN} ${box.minY - FIT_MARGIN} ${width} ${height}`);
      clone.setAttribute('width', String(width));
      clone.setAttribute('height', String(height));
      clone.setAttribute('font-family', FONT);
      clone.insertBefore(svgEl('rect', {
        x: box.minX - FIT_MARGIN,
        y: box.minY - FIT_MARGIN,
        width,
        height,
        fill: theme.bg,
      }), clone.firstChild);
      const name = mapped.tab.name.replace(/\.[^.]*$/, '') || 'map';
      return { markup: new XMLSerializer().serializeToString(clone), width, height, baseName: name };
    }

    async function saveBytes(defaultName: string, filterName: string, extension: string, bytes: Uint8Array): Promise<void> {
      const filePath = await window.codepad.saveAsDialog(defaultName, { filters: [{ name: filterName, extensions: [extension] }] });
      if (!filePath) {
        return;
      }
      await window.codepad.writeBinary(filePath, bytes);
      ctx.status.set(`Saved the map as ${ctx.app.baseName(filePath)}.`);
    }

    async function renderPng(image: ExportImage): Promise<Uint8Array> {
      const picture = new Image();
      picture.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(image.markup)}`;
      await picture.decode();
      const scale = Math.min(2, EXPORT_MAX_PX / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d');
      if (!context) {
        throw new Error('The canvas is not available.');
      }
      context.drawImage(picture, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) {
        throw new Error('The picture could not be encoded.');
      }
      return new Uint8Array(await blob.arrayBuffer());
    }

    async function runExport(kind: 'svg' | 'png' | 'copy'): Promise<void> {
      const image = exportImage();
      if (!image) {
        ctx.status.set('There is no map to export.');
        return;
      }
      try {
        if (kind === 'copy') {
          await ctx.clipboard.write(image.markup);
          ctx.status.set('Copied the map as SVG text.');
        } else if (kind === 'svg') {
          await saveBytes(`${image.baseName}-map.svg`, 'SVG image', 'svg', new TextEncoder().encode(image.markup));
        } else {
          await saveBytes(`${image.baseName}-map.png`, 'PNG image', 'png', await renderPng(image));
        }
      } catch (error) {
        ctx.status.set(`The map could not be exported: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    // ---- toolbar --------------------------------------------------------------------------------------------

    function addButton(text: string, title: string, onClick: (button: HTMLButtonElement) => void): void {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'cp-map-button';
      button.textContent = text;
      button.title = title;
      button.setAttribute('aria-label', title);
      button.addEventListener('click', () => onClick(button));
      buttons.appendChild(button);
    }

    addButton('Refresh', 'Rebuild the map', () => refresh());
    addButton('Expand', 'Expand all branches', () => setAllCollapsed(false));
    addButton('Collapse', 'Collapse all branches', () => setAllCollapsed(true));
    addButton('Fit', 'Fit the map to the panel', () => fit());
    addButton('+', 'Zoom in', () => zoomAt(ZOOM_STEP, stage.clientWidth / 2, stage.clientHeight / 2));
    addButton('-', 'Zoom out', () => zoomAt(1 / ZOOM_STEP, stage.clientWidth / 2, stage.clientHeight / 2));
    addButton('Export', 'Export the map', (button) => {
      const rect = button.getBoundingClientRect();
      ctx.ui.contextMenu(rect.left, rect.bottom, [
        { label: 'Save as SVG...', run: () => void runExport('svg') },
        { label: 'Save as PNG...', run: () => void runExport('png') },
        { separator: true },
        { label: 'Copy SVG to clipboard', run: () => void runExport('copy') },
      ]);
    });

    /** Opens the collapsed branches that hide a match; true when the node or something below it matches. */
    function expandForMatches(node: CodePadMindMapNode, collapsed: Set<string>): boolean {
      let below = false;
      for (const child of node.children) {
        if (expandForMatches(child, collapsed)) {
          below = true;
        }
      }
      if (below) {
        collapsed.delete(node.id);
      }
      return below || node.label.toLowerCase().includes(needle);
    }

    filter.addEventListener('input', () => {
      needle = filter.value.trim().toLowerCase();
      if (mapped && needle !== '') {
        expandForMatches(mapped.tree, mapped.state.collapsed);
        render();
      } else {
        applyMarks();
      }
    });
    filter.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || needle === '') {
        return;
      }
      const matching = items.filter((item) => item.node.label.toLowerCase().includes(needle));
      if (matching.length === 0) {
        return;
      }
      const current = selectedItem();
      const after = current ? matching.findIndex((item) => item === current) : -1;
      select(matching[(after + 1) % matching.length]);
    });

    // ---- pointer and keyboard -------------------------------------------------------------------------------

    function itemOf(target: EventTarget | null): { item: Placed | null; chevron: boolean } {
      if (!(target instanceof Element)) {
        return { item: null, chevron: false };
      }
      const group = target.closest('[data-node]');
      const id = group ? group.getAttribute('data-node') : null;
      return { item: id !== null ? byId.get(id) ?? null : null, chevron: target.closest('[data-chevron]') !== null };
    }

    let suppressClick = false;

    function closeDetail(): void {
      detail.hidden = true;
      svg.focus();
    }

    function showDetail(item: Placed): void {
      if (!mapped) {
        return;
      }
      detailTitle.textContent = item.node.label;
      const text = CodePadMindMap.detailOf(documentText(mapped.tab), mapped.tree, item.node.id);
      detailText = text;
      const viewer = window.CodePadMarkdownView;
      detailBody.classList.remove('cp-md-embed');
      if (mapped.tab.model.getLanguageId() === 'markdown' && viewer) {
        // Markdown is shown rendered (colored headings, code, diagrams, tables, images), like the Read Mode preview.
        viewer.renderInto(detailBody, text, mapped.tab.path);
      } else {
        detailBody.textContent = text;
      }
      detail.hidden = false;
      detailClose.focus();
    }

    detailClose.addEventListener('click', closeDetail);
    detailX.addEventListener('click', closeDetail);
    detailCopy.addEventListener('click', () => void ctx.clipboard.write(detailText));
    detail.addEventListener('click', (event) => {
      if (event.target === detail) {
        closeDetail();
      }
    });
    detail.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeDetail();
      }
    });

    svg.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) {
        return;
      }
      const startX = event.clientX;
      const startY = event.clientY;
      const origin = { ...view };
      let moved = false;
      const onMove = (move: PointerEvent): void => {
        const dx = move.clientX - startX;
        const dy = move.clientY - startY;
        if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) {
          return;
        }
        moved = true;
        view = { ...origin, tx: origin.tx + dx, ty: origin.ty + dy };
        applyView();
      };
      const onUp = (): void => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        suppressClick = moved;
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    svg.addEventListener('click', (event) => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      svg.focus();
      const { item, chevron } = itemOf(event.target);
      if (!item) {
        return;
      }
      select(item);
      if (chevron) {
        toggle(item);
      } else if (item.node.more === true) {
        // A "+N more" node has no text of its own: one click opens or closes it (the second click of a double click is ignored).
        if (event.detail <= 1) {
          toggle(item);
        }
      } else {
        jump(item);
      }
    });

    svg.addEventListener('dblclick', (event) => {
      const { item, chevron } = itemOf(event.target);
      if (item && !chevron && item.depth > 0 && item.node.more !== true) {
        showDetail(item);
      }
    });

    svg.addEventListener('wheel', (event) => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      if (event.ctrlKey) {
        zoomAt(event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, event.clientX - rect.left, event.clientY - rect.top);
      } else {
        view = { ...view, tx: view.tx - event.deltaX, ty: view.ty - event.deltaY };
        applyView();
      }
    }, { passive: false });

    svg.addEventListener('keydown', (event) => {
      if (!mapped || items.length === 0) {
        return;
      }
      const top = items[0];
      const current = selectedItem() ?? top;
      let next: Placed | null = null;
      switch (event.key) {
        case 'ArrowRight':
        case 'ArrowLeft': {
          const direction = event.key === 'ArrowRight' ? 1 : -1;
          if (current.depth === 0) {
            next = current.children.find((child) => child.side === direction) ?? null;
          } else if (current.side === direction) {
            if (current.collapsed) {
              toggle(current);
              event.preventDefault();
              return;
            }
            next = current.children[0] ?? null;
          } else {
            next = current.parent;
          }
          break;
        }
        case 'ArrowDown':
        case 'ArrowUp': {
          const siblings = current.parent ? current.parent.children.filter((sibling) => sibling.side === current.side) : [];
          const index = siblings.indexOf(current);
          next = siblings[index + (event.key === 'ArrowDown' ? 1 : -1)] ?? null;
          break;
        }
        case 'Home':
          next = top;
          break;
        case 'Enter':
          jump(current);
          event.preventDefault();
          return;
        case ' ':
          toggle(current);
          event.preventDefault();
          return;
        default:
          return;
      }
      event.preventDefault();
      if (next) {
        select(next);
      }
    });

    const offEvents = [
      ctx.events.on('tab:activated', schedule),
      ctx.events.on('tab:modeChanged', schedule),
      ctx.events.on('tab:reloaded', schedule),
      ctx.events.on('theme:changed', schedule),
      ctx.events.on('settings:changed', (change) => {
        if (change.key === 'ui.theme') {
          schedule();
        }
      }),
    ];

    showNote(NOTE_NO_TEXT);

    return {
      onShow() {
        visible = true;
        refresh();
      },
      onHide() {
        visible = false;
        window.clearTimeout(timer);
        track(null);
      },
      dispose() {
        window.clearTimeout(timer);
        track(null);
        offEvents.forEach((off) => off());
      },
    };
  }

  CodePadFeatures.register('map-panel', {
    init(ctx) {
      const main = document.getElementById('main');
      const tabs = document.getElementById('tabs');
      if (!main || !tabs) {
        throw new Error('The main area is missing.');
      }
      const view = document.createElement('section');
      view.id = 'map-view';
      view.setAttribute('aria-label', 'Map');
      const header = document.createElement('div');
      header.className = 'cp-map-view-head';
      const title = document.createElement('span');
      title.textContent = 'Map';
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'cp-map-button';
      close.textContent = 'Close Map';
      close.title = 'Close the map (Esc)';
      header.append(title, close);
      const body = document.createElement('div');
      body.className = 'cp-map-view-body';
      view.append(header, body);
      tabs.after(view);
      const instance = createPanel(body, ctx);

      function setOpen(open: boolean): void {
        if (open === (document.body.dataset.mapView === 'on')) {
          return;
        }
        if (open) {
          document.body.dataset.mapView = 'on';
          instance.onShow?.();
        } else {
          delete document.body.dataset.mapView;
          instance.onHide?.();
          ctx.editor.layout();
        }
      }

      close.addEventListener('click', () => setOpen(false));
      view.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          setOpen(false);
        }
      });
      CodePadCommands.register({
        id: 'view.map',
        run: () => setOpen(document.body.dataset.mapView !== 'on'),
      });
    },
  });
})();
