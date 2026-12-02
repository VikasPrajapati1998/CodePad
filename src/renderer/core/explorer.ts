/**
 * The Explorer (file tree of the opened folder): lazy tree, multi-select, context menu, keyboard and drag and drop
 * file management, toolbar and the empty state. All file changes go through `window.codepad.files` (main validates
 * every path); this module only names entries it read from the tree and never builds paths from user text.
 *
 * There is no directory watcher: after every operation the affected folders are read again (`refreshDirs`), keeping
 * the expanded folders. Open tabs follow their file (`repointTab`) or stay open without a file (`markFileGone`).
 */
(() => {
  /** dataTransfer type of an Explorer drag; a drag without real files never reaches the preload's drop handler. */
  const ENTRY_TYPE = 'application/x-codepad-entries';
  const EXPAND_DELAY_MS = 700;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const FAILURE_TEXT: Record<string, string> = {
    exists: 'An item with that name already exists.',
    notFound: 'The item no longer exists.',
    denied: 'Access was denied.',
    io: 'The disk operation failed.',
    invalid: 'That name or location is not allowed.',
    invalidName: 'That name is not allowed.',
    blockedName: 'That name is not allowed.',
    outsideFolder: 'The location is outside the opened folder.',
    noFolder: 'No folder is open.',
    noParent: 'The item has no parent folder.',
    notFolder: 'The destination is not a folder.',
    notFile: 'That is not a file.',
    unchanged: 'The item is already in that folder.',
    isRoot: 'The opened folder itself cannot be changed here.',
    link: 'Links and junctions are not supported.',
    intoItself: 'A folder cannot be moved into itself.',
    tooLarge: 'That is too large to copy.',
    folderOpen: 'A folder is already open.',
  };

  const ICONS = {
    newFile: ['M4 1.5h5l3 3v10H4z', 'M9 1.5v3h3', 'M8 8v4M6 10h4'],
    newFolder: ['M1.5 3.5h4l1.5 1.5h7.5v8h-13z', 'M8 7v4M6 9h4'],
    refresh: ['M13 8a5 5 0 1 1-1.6-3.7', 'M13 2.5v3h-3'],
    collapse: ['M2.5 2.5h11v11h-11z', 'M5.5 8h5'],
  };

  interface TreeNode {
    path: string;
    isDir: boolean;
    depth: number;
    row: HTMLElement;
    arrow: HTMLElement;
    /** Container of the rows of a folder; null for files. */
    children: HTMLElement | null;
    loaded: boolean;
  }

  interface Clip {
    mode: 'cut' | 'copy';
    paths: string[];
  }

  function create(deps: CodePadExplorerDeps): CodePadExplorerController {
    const { api, ui, bus, platform, tree, title, toolbar } = deps;
    const mac = platform === 'darwin';
    const mod = mac ? 'Cmd+' : 'Ctrl+';

    let rootPath: string | null = null;
    /** Rows by key (see `key`); only rows that exist in the DOM. */
    const nodes = new Map<string, TreeNode>();
    const expanded = new Set<string>();
    let selected = new Set<string>();
    let anchor: string | null = null;
    let clip: Clip | null = null;
    let activeKey: string | null = null;
    let dragged: string[] = [];
    let dropKey: string | null = null;
    let expandTimer: number | undefined;
    let tail: Promise<void> = Promise.resolve();

    // ---------- Paths ----------

    /** Comparison key of a path: forward slashes, no trailing slash, lower case on Windows. */
    const key = (filePath: string): string => {
      let normal = filePath.replace(/\\/g, '/');
      while (normal.length > 1 && normal.endsWith('/') && !/^[A-Za-z]:\/$/.test(normal)) {
        normal = normal.slice(0, -1);
      }
      return platform === 'win32' ? normal.toLowerCase() : normal;
    };
    const dirName = (filePath: string): string => {
      const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
      return index > 0 ? filePath.slice(0, index) : filePath;
    };
    const isInside = (child: string, parent: string): boolean => key(child).startsWith(`${key(parent)}/`);

    /** The path `filePath` gets when `from` becomes `to`; null when it is not `from` or inside it. */
    function rebase(filePath: string, from: string, to: string): string | null {
      if (key(filePath) === key(from)) {
        return to;
      }
      return isInside(filePath, from) ? to + filePath.slice(from.length) : null;
    }

    /** Drops every path that lies inside another path of the list. */
    const topLevel = (paths: string[]): string[] => paths.filter((p) => !paths.some((other) => isInside(p, other)));

    // ---------- Messages ----------

    const messageFor = (failure: CpFileOpFailure): string =>
      Object.hasOwn(FAILURE_TEXT, failure.code) ? FAILURE_TEXT[failure.code] : 'The operation failed.';
    const isCancelled = (failure: CpFileOpFailure): boolean => failure.cancelled === true || failure.code === 'cancelled';
    function fail(action: string, failure: CpFileOpFailure): void {
      if (!isCancelled(failure)) {
        deps.setStatus(`${action}: ${messageFor(failure)}`);
      }
    }

    function nameProblem(value: string): string | null {
      const name = value.trim();
      if (!name) {
        return 'Enter a name.';
      }
      if (/[\\/:*?"<>|\x00-\x1f]/.test(name)) {
        return 'A name cannot contain \\ / : * ? " < > |';
      }
      if (name === '.' || name === '..' || /[. ]$/.test(name)) {
        return 'That name is not allowed.';
      }
      return null;
    }

    // ---------- Serialized tree work ----------

    /** Tree rendering never overlaps: each piece of work starts when the previous one is done. */
    function serial(work: () => Promise<void>): Promise<void> {
      const next = tail.then(async () => {
        await work();
        highlightActive();
      });
      tail = next.catch(() => undefined);
      return next;
    }

    // ---------- Rendering ----------

    async function renderDir(container: HTMLElement, dirPath: string, depth: number): Promise<void> {
      let entries: CpDirEntry[];
      try {
        entries = await api.readDir(dirPath);
      } catch {
        deps.setStatus(`Could not read ${deps.baseName(dirPath)}.`);
        return;
      }
      for (const entry of entries) {
        const entryKey = key(entry.path);
        const row = document.createElement('div');
        row.className = 'tree-row';
        row.dataset.path = entry.path;
        row.draggable = true;
        row.setAttribute('role', 'treeitem');
        row.setAttribute('aria-level', String(depth + 1));
        row.style.paddingLeft = `${8 + depth * 12}px`;
        const arrow = document.createElement('span');
        arrow.className = 'arrow';
        arrow.textContent = entry.isDirectory ? '▸' : '';
        const label = document.createElement('span');
        label.className = 'label';
        label.textContent = deps.displayName(entry.name);
        row.append(arrow, label);
        container.appendChild(row);

        let children: HTMLElement | null = null;
        if (entry.isDirectory) {
          children = document.createElement('div');
          children.hidden = true;
          row.setAttribute('aria-expanded', 'false');
          container.appendChild(children);
        }
        const node: TreeNode = { path: entry.path, isDir: entry.isDirectory, depth, row, arrow, children, loaded: false };
        nodes.set(entryKey, node);
        paintNode(entryKey, node);
        if (node.isDir && expanded.has(entryKey)) {
          await setOpen(node, true);
        }
      }
    }

    async function setOpen(node: TreeNode, open: boolean): Promise<void> {
      const { children } = node;
      if (!children) {
        return;
      }
      const nodeKey = key(node.path);
      node.arrow.textContent = open ? '▾' : '▸';
      node.row.setAttribute('aria-expanded', String(open));
      children.hidden = !open;
      if (!open) {
        expanded.delete(nodeKey);
        return;
      }
      expanded.add(nodeKey);
      if (!node.loaded) {
        node.loaded = true;
        await renderDir(children, node.path, node.depth + 1);
      }
    }

    function purgeBelow(dirPath: string): void {
      const prefix = `${key(dirPath)}/`;
      [...nodes.keys()].filter((k) => k.startsWith(prefix)).forEach((k) => nodes.delete(k));
    }

    /** Reads one folder again (the root or a loaded folder of the tree); folders that were never opened are skipped. */
    async function refreshOne(dirPath: string): Promise<void> {
      if (!rootPath) {
        return;
      }
      if (key(dirPath) === key(rootPath)) {
        nodes.clear();
        activeKey = null;
        tree.replaceChildren();
        await renderDir(tree, rootPath, 0);
        return;
      }
      const node = nodes.get(key(dirPath));
      if (!node || !node.children || !node.loaded) {
        return;
      }
      purgeBelow(dirPath);
      node.children.replaceChildren();
      await renderDir(node.children, node.path, node.depth + 1);
    }

    function refreshDirs(dirs: string[]): Promise<void> {
      return serial(async () => {
        const seen = new Set<string>();
        for (const dirPath of dirs) {
          if (!seen.has(key(dirPath))) {
            seen.add(key(dirPath));
            await refreshOne(dirPath);
          }
        }
        selected = new Set([...selected].filter((k) => nodes.has(k)));
        paintAll();
      });
    }

    /** Opens the folders leading to `dirPath` (they are read when they were never loaded). */
    async function expandTo(dirPath: string): Promise<void> {
      if (!rootPath) {
        return;
      }
      const chain: string[] = [];
      let current = dirPath;
      while (isInside(current, rootPath)) {
        chain.unshift(current);
        current = dirName(current);
      }
      for (const folder of chain) {
        const node = nodes.get(key(folder));
        if (node && node.isDir && !expanded.has(key(folder))) {
          await setOpen(node, true);
        }
      }
    }

    /** Refreshes `dirs`, opens the folders that hold `select` and selects those entries. */
    async function settle(dirs: string[], select: string[] = []): Promise<void> {
      await refreshDirs(dirs);
      for (const entry of select) {
        await serial(() => expandTo(dirName(entry)));
      }
      const keys = select.map(key).filter((k) => nodes.has(k));
      setSelection(keys, keys[0] ?? null);
      const first = keys.length > 0 ? nodes.get(keys[0]) : undefined;
      if (first) {
        first.row.scrollIntoView({ block: 'nearest' });
      }
    }

    function showEmpty(): void {
      rootPath = null;
      nodes.clear();
      expanded.clear();
      selected = new Set<string>();
      anchor = null;
      clip = null;
      activeKey = null;
      title.textContent = 'No folder open';
      toolbar.hidden = true;
      const box = document.createElement('div');
      box.className = 'explorer-empty';
      const text = document.createElement('p');
      text.textContent = 'No folder opened';
      const open = document.createElement('button');
      open.type = 'button';
      open.textContent = 'Open Folder';
      open.addEventListener('click', () => deps.execute('file.openFolder'));
      const make = document.createElement('button');
      make.type = 'button';
      make.textContent = 'New Folder';
      make.addEventListener('click', () => deps.execute('file.newFolder'));
      box.append(text, open, make);
      tree.replaceChildren(box);
    }

    // ---------- Selection and highlight ----------

    function paintNode(nodeKey: string, node: TreeNode): void {
      const isSelected = selected.has(nodeKey);
      node.row.classList.toggle('selected', isSelected);
      node.row.setAttribute('aria-selected', String(isSelected));
      node.row.classList.toggle('cut', clip !== null && clip.mode === 'cut' && clip.paths.some((p) => key(p) === nodeKey));
    }

    function paintAll(): void {
      nodes.forEach((node, nodeKey) => paintNode(nodeKey, node));
    }

    function setSelection(keys: string[], anchorKey: string | null): void {
      selected = new Set(keys);
      anchor = anchorKey;
      paintAll();
    }

    const selectedPaths = (): string[] => [...selected].flatMap((k) => {
      const node = nodes.get(k);
      return node ? [node.path] : [];
    });

    /** The folder that is the single selected entry, or null. */
    function selectedFolder(): string | null {
      const paths = selectedPaths();
      const node = paths.length === 1 ? nodes.get(key(paths[0])) : undefined;
      return node && node.isDir ? node.path : null;
    }

    /** Where new entries and pastes go: the selected folder, the folder of the selected file, else the root. */
    function defaultTarget(): string | null {
      const paths = selectedPaths();
      if (paths.length === 1) {
        const node = nodes.get(key(paths[0]));
        if (node) {
          return node.isDir ? node.path : dirName(node.path);
        }
      }
      return rootPath;
    }

    function highlightActive(): void {
      if (activeKey) {
        const previous = nodes.get(activeKey);
        if (previous) {
          previous.row.classList.remove('active');
        }
      }
      const activePath = deps.getActivePath();
      activeKey = activePath ? key(activePath) : null;
      const node = activeKey ? nodes.get(activeKey) : undefined;
      if (node) {
        node.row.classList.add('active');
      }
    }

    function nodeAt(target: EventTarget | null): TreeNode | null {
      if (!(target instanceof Element)) {
        return null;
      }
      const row = target.closest<HTMLElement>('.tree-row');
      const rowPath = row ? row.dataset.path : undefined;
      return rowPath ? nodes.get(key(rowPath)) ?? null : null;
    }

    function selectRange(node: TreeNode): void {
      const rows = [...tree.querySelectorAll<HTMLElement>('.tree-row')].filter((row) => row.getClientRects().length > 0);
      const keys = rows.map((row) => key(row.dataset.path ?? ''));
      const from = anchor ? keys.indexOf(anchor) : -1;
      const to = keys.indexOf(key(node.path));
      if (from < 0 || to < 0) {
        setSelection([key(node.path)], key(node.path));
        return;
      }
      setSelection(keys.slice(Math.min(from, to), Math.max(from, to) + 1), anchor);
    }

    // ---------- Tabs ----------

    function repointUnder(from: string, to: string): void {
      deps.listTabs().forEach((tab) => {
        const next = tab.path ? rebase(tab.path, from, to) : null;
        if (next !== null) {
          deps.repointTab(tab, next);
        }
      });
    }

    function dropUnder(removed: string): void {
      deps.listTabs().forEach((tab) => {
        if (tab.path && rebase(tab.path, removed, removed) !== null) {
          deps.markFileGone(tab);
        }
      });
    }

    function rebaseExpanded(from: string, to: string): void {
      const fromKey = key(from);
      const toKey = key(to);
      [...expanded]
        .filter((k) => k === fromKey || k.startsWith(`${fromKey}/`))
        .forEach((k) => {
          expanded.delete(k);
          expanded.add(toKey + k.slice(fromKey.length));
        });
    }

    // ---------- Operations ----------

    async function newFile(dir?: string): Promise<void> {
      const parent = dir ?? defaultTarget();
      if (!parent) {
        return;
      }
      const name = await ui.prompt({ title: 'New File', label: `Name (in ${deps.displayName(deps.baseName(parent))})`, validate: nameProblem });
      if (name === null) {
        return;
      }
      const result = await api.files.newFile(parent, name.trim());
      if (!result.ok) {
        fail('Could not create the file', result);
        return;
      }
      await settle([parent], [result.path]);
      await deps.openPath(result.path);
      deps.setStatus(`Created ${name.trim()}.`);
    }

    async function newFolder(): Promise<void> {
      if (!rootPath) {
        const made = await api.newFolderDialog();
        if (made.ok) {
          await deps.openFolderAt(made.path);
        } else {
          fail('Could not create the folder', made);
        }
        return;
      }
      await newFolderIn(defaultTarget() ?? rootPath);
    }

    async function renameSelected(): Promise<void> {
      const paths = selectedPaths();
      if (paths.length !== 1) {
        return;
      }
      const from = paths[0];
      const current = deps.baseName(from);
      const entered = await ui.prompt({ title: 'Rename', label: 'New name', value: current, validate: nameProblem });
      const name = entered === null ? '' : entered.trim();
      if (!name || name === current) {
        return;
      }
      const result = await api.files.rename(from, name, true);
      if (!result.ok) {
        fail('Could not rename', result);
        return;
      }
      rebaseExpanded(from, result.path);
      repointUnder(from, result.path);
      await settle([dirName(from)], [result.path]);
      deps.setStatus(`Renamed to ${name}.`);
    }

    async function trashSelected(): Promise<void> {
      const paths = topLevel(selectedPaths());
      const gone: string[] = [];
      for (const target of paths) {
        const result = await api.files.trash(target);
        if (!result.ok) {
          fail(`Could not delete ${deps.baseName(target)}`, result);
          break;
        }
        gone.push(target);
      }
      if (gone.length === 0) {
        return;
      }
      gone.forEach((removed) => {
        dropUnder(removed);
        [...expanded].filter((k) => k === key(removed) || k.startsWith(`${key(removed)}/`)).forEach((k) => expanded.delete(k));
      });
      deps.setStatus(`Moved ${gone.length === 1 ? deps.baseName(gone[0]) : `${gone.length} items`} to the trash.`);
      await settle(gone.map(dirName));
    }

    function copyOrCut(mode: 'cut' | 'copy'): void {
      const paths = topLevel(selectedPaths());
      if (paths.length === 0) {
        return;
      }
      clip = { mode, paths };
      paintAll();
      deps.setStatus(`${mode === 'cut' ? 'Cut' : 'Copied'} ${paths.length === 1 ? deps.baseName(paths[0]) : `${paths.length} items`}.`);
    }

    /** Moves or copies entries into `destDir` and reports one summary. */
    async function transfer(paths: string[], destDir: string, move: boolean): Promise<void> {
      const result = move ? await api.files.moveEntries(paths, destDir) : await api.files.copy(paths, destDir);
      if (!result.ok) {
        fail(move ? 'Could not move' : 'Could not copy', result);
        return;
      }
      const dirs = [destDir];
      const created: string[] = [];
      let failed = 0;
      let skipped = 0;
      let firstProblem = '';
      result.items.forEach((item) => {
        if (item.ok) {
          created.push(item.path);
          skipped += item.skipped ?? 0;
          if (move) {
            rebaseExpanded(item.from, item.path);
            repointUnder(item.from, item.path);
            dirs.push(dirName(item.from));
          }
          return;
        }
        failed += 1;
        firstProblem = firstProblem || `${deps.baseName(item.from)}: ${messageFor(item)}`;
      });
      if (move && created.length > 0) {
        clip = null;
      }
      const verb = move ? 'moved' : 'copied';
      const note = skipped > 0 ? ' Links were left out.' : '';
      deps.setStatus(
        failed > 0
          ? `${failed} item(s) could not be ${verb}. ${firstProblem}${note}`
          : `${created.length === 1 ? 'Item' : `${created.length} items`} ${verb}.${note}`,
      );
      await settle(dirs, created);
    }

    async function paste(destDir: string | null): Promise<void> {
      if (!clip || !destDir) {
        return;
      }
      await transfer(clip.paths, destDir, clip.mode === 'cut');
    }

    function copyText(text: string): void {
      navigator.clipboard.writeText(text).then(
        () => deps.setStatus('Copied to the clipboard.'),
        () => deps.setStatus('Could not copy to the clipboard.'),
      );
    }

    function relativePath(filePath: string): string {
      return rootPath && isInside(filePath, rootPath) ? filePath.slice(rootPath.length + 1) : filePath;
    }

    const revealLabel = platform === 'win32' ? 'Reveal in File Explorer' : platform === 'darwin' ? 'Reveal in Finder' : 'Reveal in File Manager';

    // ---------- Context menu ----------

    function showMenu(x: number, y: number, node: TreeNode | null): void {
      if (!rootPath) {
        return;
      }
      const paths = node ? selectedPaths() : [];
      const single = paths.length === 1;
      const folder = node ? (node.isDir ? node.path : dirName(node.path)) : rootPath;
      const subject = single ? paths[0] : node ? null : rootPath;
      const sections: CodePadContextMenuItem[][] = [];
      if (node && !node.isDir && single) {
        const filePath = node.path;
        sections.push([{ label: 'Open', run: () => void deps.openPath(filePath) }]);
      }
      sections.push([
        { label: 'New File...', run: () => void newFile(folder) },
        { label: 'New Folder...', run: () => void newFolderIn(folder) },
      ]);
      const clipboard: CodePadContextMenuItem[] = [];
      if (node) {
        clipboard.push({ label: 'Cut', accelerator: `${mod}X`, run: () => copyOrCut('cut') }, { label: 'Copy', accelerator: `${mod}C`, run: () => copyOrCut('copy') });
      }
      clipboard.push({ label: 'Paste', accelerator: `${mod}V`, disabled: clip === null, run: () => void paste(folder) });
      sections.push(clipboard);
      const where: CodePadContextMenuItem[] = [];
      if (paths.length > 1) {
        where.push({ label: 'Copy Path', run: () => copyText(paths.join('\n')) }, { label: 'Copy Relative Path', run: () => copyText(paths.map(relativePath).join('\n')) });
      } else if (subject) {
        where.push({ label: 'Copy Path', run: () => copyText(subject) }, { label: 'Copy Relative Path', disabled: key(subject) === key(rootPath), run: () => copyText(relativePath(subject)) });
        where.push({ label: revealLabel, run: () => void api.reveal(subject) });
      }
      sections.push(where);
      if (node) {
        sections.push([
          { label: 'Rename', accelerator: 'F2', disabled: !single, run: () => void renameSelected() },
          { label: 'Delete', accelerator: mac ? `${mod}Backspace` : 'Delete', run: () => void trashSelected() },
        ]);
      } else {
        sections.push([
          { label: 'Refresh Explorer', run: () => void refresh() },
          { label: 'Collapse Folders', run: () => collapseAll() },
        ]);
      }
      const items: CodePadContextMenuItem[] = [];
      sections.filter((section) => section.length > 0).forEach((section, index) => {
        if (index > 0) {
          items.push({ separator: true });
        }
        items.push(...section);
      });
      ui.contextMenu(x, y, items);
    }

    /** New Folder inside a given folder (the menu names the folder; the command uses the selection). */    async function newFolderIn(parent: string): Promise<void> {
      const name = await ui.prompt({ title: 'New Folder', label: `Name (in ${deps.displayName(deps.baseName(parent))})`, validate: nameProblem });
      if (name === null) {
        return;
      }
      const result = await api.files.mkdir(parent, name.trim(), true);
      if (!result.ok) {
        fail('Could not create the folder', result);
        return;
      }
      await settle([parent], [result.path]);
      deps.setStatus(`Created the folder ${name.trim()}.`);
    }

    // ---------- Drag and drop ----------

    function clearDrop(): void {
      window.clearTimeout(expandTimer);
      expandTimer = undefined;
      tree.classList.remove('drop-root');
      if (dropKey) {
        const previous = nodes.get(dropKey);
        if (previous) {
          previous.row.classList.remove('drop-target');
        }
      }
      dropKey = null;
    }

    /** The folder a drop at `target` would go to: the folder row, the folder of a file row, else the root. */
    function dropFolder(target: EventTarget | null): string | null {
      const node = nodeAt(target);
      if (!node) {
        return rootPath;
      }
      return node.isDir ? node.path : dirName(node.path);
    }

    /** A folder never goes into itself; a move into the folder the entries already are in changes nothing. */
    function canDrop(sources: string[], dest: string, copy: boolean): boolean {
      const fine = sources.every((source) => key(source) !== key(dest) && !isInside(dest, source));
      return fine && (copy || sources.some((source) => key(dirName(source)) !== key(dest)));
    }

    function markDrop(dest: string): void {
      const destKey = key(dest);
      if (destKey === dropKey) {
        return;
      }
      clearDrop();
      dropKey = destKey;
      if (rootPath && destKey === key(rootPath)) {
        tree.classList.add('drop-root');
        return;
      }
      const node = nodes.get(destKey);
      if (node) {
        node.row.classList.add('drop-target');
        if (node.isDir && !expanded.has(destKey)) {
          expandTimer = window.setTimeout(() => void serial(() => setOpen(node, true)), EXPAND_DELAY_MS);
        }
      }
    }

    const wantsCopy = (event: DragEvent): boolean => event.ctrlKey || (mac && event.altKey);

    tree.addEventListener('dragstart', (event) => {
      const node = nodeAt(event.target);
      if (!node || !event.dataTransfer) {
        return;
      }
      const nodeKey = key(node.path);
      if (!selected.has(nodeKey)) {
        setSelection([nodeKey], nodeKey);
      }
      dragged = topLevel(selectedPaths());
      event.dataTransfer.setData(ENTRY_TYPE, String(dragged.length));
      event.dataTransfer.effectAllowed = 'copyMove';
    });
    tree.addEventListener('dragover', (event) => {
      if (dragged.length === 0 || !event.dataTransfer || !event.dataTransfer.types.includes(ENTRY_TYPE)) {
        return;
      }
      const dest = dropFolder(event.target);
      const copy = wantsCopy(event);
      if (!dest || !canDrop(dragged, dest, copy)) {
        event.dataTransfer.dropEffect = 'none';
        clearDrop();
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = copy ? 'copy' : 'move';
      markDrop(dest);
    });
    tree.addEventListener('dragleave', (event) => {
      if (!(event.relatedTarget instanceof Node) || !tree.contains(event.relatedTarget)) {
        clearDrop();
      }
    });
    tree.addEventListener('drop', (event) => {
      if (dragged.length === 0 || !event.dataTransfer || !event.dataTransfer.types.includes(ENTRY_TYPE)) {
        return;
      }
      // An Explorer drag carries no files, so the preload's drop listener ignores it; stop it here as well.
      event.preventDefault();
      event.stopPropagation();
      const dest = dropFolder(event.target);
      const copy = wantsCopy(event);
      const paths = dragged;
      clearDrop();
      dragged = [];
      if (dest && paths.length > 0 && canDrop(paths, dest, copy)) {
        void transfer(paths, dest, !copy);
      }
    });
    tree.addEventListener('dragend', () => {
      clearDrop();
      dragged = [];
    });

    // ---------- Mouse and keyboard ----------

    tree.addEventListener('click', (event) => {
      const node = nodeAt(event.target);
      if (!node) {
        setSelection([], null);
        return;
      }
      const nodeKey = key(node.path);
      if (event.shiftKey && anchor) {
        selectRange(node);
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        const next = new Set(selected);
        if (!next.delete(nodeKey)) {
          next.add(nodeKey);
        }
        setSelection([...next], nodeKey);
        return;
      }
      setSelection([nodeKey], nodeKey);
      if (node.isDir) {
        void serial(() => setOpen(node, !expanded.has(nodeKey)));
      } else {
        void deps.openPath(node.path);
      }
    });

    tree.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const node = nodeAt(event.target);
      if (node && !selected.has(key(node.path))) {
        setSelection([key(node.path)], key(node.path));
      } else if (!node) {
        setSelection([], null);
      }
      tree.focus();
      showMenu(event.clientX, event.clientY, node);
    });

    tree.addEventListener('keydown', (event) => {
      if (!rootPath) {
        return;
      }
      const command = mac ? event.metaKey : event.ctrlKey;
      const plain = !event.shiftKey && !event.altKey;
      if (event.key === 'F2' && plain && !command) {
        void renameSelected();
      } else if ((event.key === 'Delete' && !command) || (mac && command && event.key === 'Backspace')) {
        void trashSelected();
      } else if (command && plain && event.key.toLowerCase() === 'c') {
        copyOrCut('copy');
      } else if (command && plain && event.key.toLowerCase() === 'x') {
        copyOrCut('cut');
      } else if (command && plain && event.key.toLowerCase() === 'v') {
        void paste(defaultTarget());
      } else if (event.key === 'Enter' && plain && !command) {
        const paths = selectedPaths();
        const node = paths.length === 1 ? nodes.get(key(paths[0])) : undefined;
        if (node && node.isDir) {
          void serial(() => setOpen(node, !expanded.has(key(node.path))));
        } else if (node) {
          void deps.openPath(node.path);
        }
      } else {
        return;
      }
      event.preventDefault();
    });

    // ---------- Toolbar ----------

    function toolbarButton(label: string, icon: string[], onClick: () => void): HTMLButtonElement {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'explorer-btn';
      button.title = label;
      button.setAttribute('aria-label', label);
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.setAttribute('width', '16');
      svg.setAttribute('height', '16');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.2');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('aria-hidden', 'true');
      icon.forEach((d) => {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', d);
        svg.appendChild(path);
      });
      button.appendChild(svg);
      button.addEventListener('click', onClick);
      return button;
    }

    toolbar.append(
      toolbarButton('New File...', ICONS.newFile, () => void newFile()),
      toolbarButton('New Folder...', ICONS.newFolder, () => void newFolder()),
      toolbarButton('Refresh Explorer', ICONS.refresh, () => void refresh()),
      toolbarButton('Collapse Folders in Explorer', ICONS.collapse, () => collapseAll()),
    );

    // ---------- Public API ----------

    function refresh(): Promise<void> {
      return rootPath ? refreshDirs([rootPath]) : Promise.resolve();
    }

    function collapseAll(): void {
      expanded.clear();
      nodes.forEach((node) => {
        if (node.children) {
          node.children.hidden = true;
          node.arrow.textContent = '▸';
          node.row.setAttribute('aria-expanded', 'false');
        }
      });
    }

    showEmpty();

    return {
      show: (dirPath) =>
        serial(async () => {
          showEmpty();
          rootPath = dirPath;
          title.textContent = deps.displayName(deps.baseName(dirPath));
          toolbar.hidden = false;
          tree.replaceChildren();
          await renderDir(tree, dirPath, 0);
          bus.emit('folder:changed', dirPath);
        }),
      clear: () => {
        showEmpty();
        bus.emit('folder:changed', '');
      },
      root: () => rootPath,
      refresh,
      collapseAll,
      highlightActive,
      selectedFolder,
      newFile,
      newFolder,
      refreshParentOf: (filePath) => (rootPath && isInside(filePath, rootPath) ? refreshDirs([dirName(filePath)]) : Promise.resolve()),
    };
  }

  window.CodePadExplorer = Object.freeze({ create });
})();
