# CodePad Architecture

Electron desktop editor built on Monaco (the VS Code editor engine). Cross-platform: Windows, macOS, Linux.

All application code is TypeScript (strict, no `any`) under `src/` and is compiled by `npm run build` (`scripts/build.mts`, run by Node directly with type stripping (Node 22.18+)) into `dist/`, which mirrors `src/`; `package.json` `main` is `dist/main.js`. HTML/CSS are copied unchanged and `assets/icon.png` goes to `dist/assets/`. Two projects: `tsconfig.main.json` (CommonJS, node types; main process, workers, preload, `shared/`, `providers/`) and `tsconfig.renderer.json` (classic scripts, DOM lib, `module: none`). Renderer files cannot import each other; their cross-file types are ambient declarations in `src/types/*.d.ts` (`renderer-globals.d.ts` for `CodePadCtx` and the window globals, `codepad-api.d.ts` for the `window.codepad` IPC API and `CpIpcChannels`, `shared-globals.d.ts`, `third-party-globals.d.ts`, plus per-area files). The paths below are relative to `src/` (e.g. `main.js` is `src/main.ts`, emitted as `dist/main.js`).

```text
CodePad/
├── package.json        # Scripts, dependencies, electron-builder packaging config (build.files lists every shipped file)
├── main.js             # Electron main process: window registry (many windows, one process; per-window allow-list, watcher, close flow), sender-checked IPC that hands handlers the calling window, command line / second instance (`codepad .`), window bounds, navigation/permission lockdown; wires the modules below
├── fileAccess.js       # Main-side file layer: per-window path allow-list (`createAccessScope`: user-approved files/root), UNC/ADS/reserved-name/symlink checks, capped reads, atomic writes, stat, hash, folder listing that omits directory links/junctions, same-file check for tab dedupe
├── mdImage.js          # Pure rules for Markdown image references (scheme/UNC/drive/ADS refusal, image extensions, magic bytes, fixed error codes)
├── textCodec.js        # Encoding layer (iconv-lite): detect (BOM, UTF-16 NUL pattern, strict UTF-8, fallback), decode, encode, checkEncodable; also used by the search worker
├── sessionStore.js     # Session persistence: HMAC-signed userData/session.json and named sessions in userData/sessions/<id>.json; re-approves saved paths (in the calling window's scope) only when the signature is valid
├── settingsStore.js    # userData/settings.json: loads, validates against the shared schema, applies validated patches, notifies main to rebuild the menu
├── userStore.js        # Atomic JSON files in userData (mode 0o600, size caps): generic read/write, recent files list (signed), macros (step grammar validated), window state (bounds + maximized)
├── integrity.js        # HMAC-SHA256 sign/verify with a random key in userData/store.key (wrapped by safeStorage when available)
├── menuBuilder.js      # Loads the static command tables, applies keybinding overrides, builds the native menu (checkbox settings, recent files submenu, roles)
├── findInFiles.js      # Find in Files driver: validates options, runs findInFilesWorker.js in a worker thread (one search per window), watchdog, cancel
├── findInFilesWorker.js# Worker thread that walks the opened folder (never follows symlinks) and matches with shared/searchCore.js
├── largeFile.js        # Large-file sessions (main): opaque handles, window reads, line index, edit overlay, find/count, streaming save; never loads the whole file
├── largeFileWorker.js  # Worker thread of a large file: background index scan, find, count
├── fileWatcher.js      # Per-directory fs.watch manager for "changed on disk" (debounced, allow-listed, ref-counted); one instance per window
├── preload.js          # contextBridge API (window.codepad, incl. window.codepad.ai) exposed to the sandboxed renderer
├── preloadInstall.js   # Preload of the model-install window only (progress in, cancel out)
├── aiIpc.js            # AI composition root: registers the ai:* channels, wires downloader, engine, summary cache; loaded defensively by main.js (stub handlers if missing)
├── chatStore.js        # Saved Bob conversations (userData/chats/<id>.json, signed): validation, limits, web cards dropped, list/load/save/remove
├── modelCatalog.js     # Pure: pinned built-in model Qwen3.5-0.8B (URL, size, SHA-256, hosts, marker, lock), legacy Qwen3 file names to clean up, host check, install exit codes
├── modelDownloader.js  # Only network code: per-model manager and two-model set, resumable download via Electron net, verification, userData/models, connectivity check
├── aiEngine.js         # Supervises the AI utility process (lazy start, idle unload, crash recovery, suggestion cache)
├── aiWorker.js         # Utility-process entry: node-llama-cpp (network kill-switch), suggestions and the summary pipeline
├── spellcheck.js       # Offline English spell checker (main): nspell + dictionary-en (Hunspell en_US), hyphen rule, personal words in userData/spell-words.json
├── webTool.js          # Bob's web tool (main): `web:search/fetch/cancel/status`; search order SearXNG (optional) -> Wikipedia + DuckDuckGo; transports `plain` (bounded GET through providers/http.js helpers, per-hop URL+DNS checks) first and the bundled Obscura (`obscura fetch`, one-shot child, verified sha256, clean env, timeouts, caps) only for JavaScript-shell pages / challenged endpoints; per-window consent, rate limit, concurrency; the only code that may reach arbitrary public hosts
├── webUrl.js           # Pure web-tool rules (unit-tested): URL/host/IP checks, query rule, SearXNG base rule and JSON parser, DuckDuckGo HTML (+ challenge) and Wikipedia JSON parsers, text sanitiser, transport fallback decision (`nextTransport`), Obscura failure codes
├── webText.js          # Pure readable-text extraction from downloaded HTML (drops script/style/nav/aside/footer/form, keeps headings/lists/paragraphs/link text) and JavaScript-shell detection (unit-tested)
├── grammarOnline.js    # Online grammar service (main): native consent once per session, calls providers/languagetool.js; `grammar:check` channel
├── dictionaries/       # en.txt (SCOWL word list, most common first) + LICENSE-SCOWL.txt, copied to dist/ by the build
├── chat.js             # Chat assistant job: prompt/excerpt/answer cleaning for the active summary model (never logged)
├── chatFiles.js        # files:create / newFile / mkdir / rename (files and folders) / trash (files and folders) inside the approved folder; native Yes/No before trashing; exports the shared helpers
├── fileTransfer.js     # files:copy / files:moveEntries: recursive copy and move of files/folders into a folder inside the approved folder (no links followed, " copy" names, no overwrite, caps), one result per source
├── fileNames.js        # Pure name rules, " copy" name generator and inside-itself check (unit-tested)
├── rewriter.js         # Pure grammar/restructure pipeline: chunking, strict prompts, output cleaning, content-preservation check with fallback to the original chunk
├── modelRegistry.js    # Signed userData/models.json: model entries, enable/active/consent, runtime(id) for main only
├── secretStore.js      # API keys encrypted with safeStorage in userData/secrets.json (write-only from the renderer, env-var fallback)
├── ggufHeader.js       # Bounded structural validation of a GGUF header before any native parsing
├── ollamaPull.js       # Pulls a GGUF blob from registry.ollama.ai (manifest digest = SHA-256, resumable, verified)
├── providers/          # Remote summary providers: http.js (https/host/redirect/size/retry rules), anthropic.js, openai.js (OpenAI-compatible), huggingface.js, index.js
├── aiPrompts.js        # Pure prompt builders, output cleaning and loop guard
├── docExtract.js       # Pure, non-AI document extraction: sections, facts (dates, numbers, links), chunking, number verification
├── summarizer.js       # Map/reduce summary pipeline with an injected complete() and number verification
├── summaryCache.js     # LRU cache of finished summaries in userData/summary-cache.json
├── aiLearning.js       # Opt-in personal learning: signed userData/ai-learning.json, phrase recall, suppression, prompt hints, summary format preference
├── NOTICE              # Shipped third-party notices (model, engine, Obscura, dependencies)
├── build/
│   ├── installer.nsh           # NSIS hooks: internet probe before install, CodePad.exe --install-model, Open With keys, per-user PATH entry for bin\, model removal on uninstall
│   ├── bin/codepad.cmd         # Windows `codepad` launcher (shipped as <install dir>\bin\codepad.cmd, starts CodePad detached)
│   ├── bin/codepad             # macOS/Linux `codepad` launcher (Contents/Resources/bin or <install dir>/bin; nohup, detached)
│   ├── entitlements.mac.plist  # macOS hardened-runtime entitlements for the AI engine
│   └── linux/deb-preinst.sh    # .deb pre-install internet check
├── assets/
│   └── icon.png        # App icon (1024x1024); window icon and electron-builder source for .ico/.icns/Linux icons
├── tests/              # node:test suites (`npm test` builds, then runs dist/tests/**/*.test.js); excluded from the installers
├── (project root) scripts/build-obscura.mts  # builds third_party/obscura with cargo into .build/obscura and stages resources/obscura/<platform>-<arch>/ (binaries, DLLs, manifest.json); run by dist:*
├── (project root) third_party/obscura/       # vendored Obscura headless browser source (Rust, Apache-2.0, pinned commit; see CODEPAD-VENDOR.md)
├── (project root) resources/obscura/         # git-ignored build output, shipped by extraResources as <install>/resources/obscura/
├── scripts/
│   └── afterPack.js    # electron-builder hook: asserts the Obscura binaries (manifest sha256, chmod 755), asserts the packaged AI engine files and the codepad launcher (chmod 755), flips Electron fuses (RunAsNode, NODE_OPTIONS, --inspect off)
├── shared/             # UMD files loaded by main (require) and by the renderer (script tag)
│   ├── settingsSchema.js   # Settings keys, types, ranges, defaults and the Monaco option each maps to; validate/sanitize
│   ├── suggestText.js      # Pure UMD (main + renderer): ghost-text context extraction (header, enclosing scope, paragraph, suffix) and deterministic sentence/statement-complete trimming
│   ├── chatIntent.js       # Pure UMD: deterministic intent parser of the AI chat (edit, insert-at, analyze, outline, duplicates, translate, move/folder, multi-step, follow-ups, file ops)
│   ├── docModel.js         # Pure UMD `CodePadDocModel`: blocks with stable ids, sections, places named in words (parseRef/resolve), outline
│   ├── docOps.js           # Pure UMD `CodePadDocOps`: structured, version-checked, atomic document operations; line diff and partial apply of accepted hunks
│   ├── chunker.js          # Pure UMD `CodePadChunker`: token estimate, model budget, heading/paragraph/sentence-aware chunks with overlap, merge
│   ├── webContext.js       # Pure UMD `CodePadWebContext`: web sources as a numbered, delimited, untrusted prompt block within a char budget; `sourcesLine`, `citations` (renderer still needs its <script> tag)
│   ├── webIntent.js        # Pure UMD `CodePadWebIntent`: deterministic, conservative `detectWebNeed(message, ctx)` -> {needed, query, reason: explicit|recent|lookup|url|knowledge}; `cleanQuery`, `urlOf` (http/https only)
│   ├── answerFormat.js     # Pure UMD `CodePadAnswerFormat`: local answer formatter (inline lists to lines, repeats removed, short paragraphs, echo stripped)
│   ├── chatCommands.js     # Pure UMD `CodePadChatCommands`: chat slash-command registry and parser (/copy, /paste, /move, /new, /append, /merge, /compare, /summarize, /explain, /rewrite, /web, /search, /read, /help, /clear, /export), '@' references (quoted names, aliases, max 10), line ranges, token at the caret for the autocomplete
│   ├── lineIndex.js        # Pure UMD `CodePadLineIndex`: sparse line-start index (LF/CRLF/CR, UTF-8/UTF-16), offset<->line, rebase after edits
│   ├── editOverlay.js      # Pure UMD `CodePadEditOverlay`: replacements keyed by original byte ranges, undo/redo, save plan
│   ├── largeWindow.js      # Pure UMD `CodePadLargeWindow`: window diff/shift/scrollbar math, line labels
│   ├── markdown.js         # Pure UMD `CodePadMarkdown`: bounded Markdown parser to a node tree (no HTML), safe link filter, image targets (`src`), `fenceLanguage` (fence info to Monaco language id); used by the Read Mode preview
│   ├── mindMap.js          # Pure UMD `CodePadMindMap`: deterministic local mind-map tree (`build(text, languageId, fileName)`) from headings/lists (Markdown), numbered/caps headings and key terms (plain text), keys (JSON/YAML/INI), declarations (code), columns (CSV); hard caps
│   ├── searchCore.js       # Pure search/replace engine (extended mode, whole word, regex) shared by Find in Files and tab search
│   └── commands/           # Static command tables: id, title, menu path, order, accelerator, when. Main builds the menu from them
│       ├── core.commands.js    # File/Edit/View items of the shell (New Untitled File `file.new`, New File... `file.newFileAt`, New Folder `file.newFolder`, Close Folder `folder.close`, New Window, palette-only `explorer.refresh`/`explorer.collapseAll`), Window and Help roles
│       ├── search.commands.js  # Search menu: Find in Files, results, bookmarks, marks, go to offset
│       ├── text.commands.js    # Edit/Tools: line ops, sorts, case, blanks, date/time, column editor, converters, hashes, clipboard history
│       ├── view.commands.js    # View/Encoding: symbols, themes, zen, summary, outline, panels, encodings, settings
│       ├── tabs.commands.js    # Tabs, files (reload, monitor, recent), sessions, compare, macros
│       └── ai.commands.js      # AI menu: ghost text, word suggestions, summaries, export, model download/delete/status
├── renderer/
│   ├── index.html      # UI shell (sidebar + tab strip, tabs, editor, bottom panel, status bar), CSP, all script/stylesheet tags in load order
│   ├── styles.css      # Theme variables and shell layout (sidebar, tabs, panels, status bar)
│   ├── app.js          # Monaco setup, tabs (text/document/diff kinds), file tree, open/save/reload, session snapshot/restore, status bar, settings applier, core commands, builds ctx and starts the features
│   ├── core/           # Infrastructure for the feature modules (owned with app.js)
│   │   ├── bus.js          # window.CodePadBus: event bus (ctx.events)
│   │   ├── commands.js     # window.CodePadCommands: register/execute/list/onExecute; adds every command to Monaco's palette
│   │   ├── settings.js     # window.CodePadSettings: synchronous cache over the main-owned settings store
│   │   ├── themes.js       # window.CodePadThemes: theme registry (dark/light built in; others defined in Monaco as cp-<id>)
│   │   ├── versions.js     # window.CodePadVersions: in-memory per-tab version snapshots (max 30), taken before every AI apply
│   │   ├── ui.js           # window.CodePadUI: modal, prompt, confirm, pick, contextMenu, output
│   │   ├── panels.js       # window.CodePadPanels: left sidebar tab strip + bottom panel host, resizers, badges
│   │   ├── explorer.js     # window.CodePadExplorer: the Explorer tree (lazy rows, multi-select, context menu, F2/Delete/Ctrl+X/C/V, drag and drop move/copy, toolbar, empty state); file changes via `api.files.*`, folders re-read after each operation, tabs follow renamed/moved files through app.js callbacks
│   │   ├── viewZoom.js     # window.CodePadViewZoom: pinch / Ctrl+wheel zoom helper (wheelFactor, clampZoom, bind); each file view scales its own content only (md preview, docx, sheet, Monaco via app.js; image and pdf have their own)
│   │   ├── features.js     # window.CodePadFeatures: register/initAll for the feature modules
│   │   └── core.css        # Styles for modals, pick lists, context menus, buttons
│   ├── editors/
│   │   ├── common.js        # window.CodePadEditors: registry (register/get) + util (lazy script/module loading, bytes, base64)
│   │   ├── docx-editor.js/.css   # Rich-text .docx editor
│   │   ├── sheet-editor.js/.css  # Spreadsheet grid for .xlsx/.xls/.ods/.csv/.tsv
│   │   ├── pdf-editor.js/.css    # PDF viewer + text-layer editor
│   │   └── image-editor.js/.css  # View-only image viewer (png/jpg/gif/webp/bmp/ico/svg/avif): fit, zoom, pan; SVG only as a data: URL in <img>
│   ├── install/        # model-install.html/.js/.css: progress window of --install-model (own preload and CSP; "Model 1 of 2")
│   └── features/       # Self-contained feature modules; they use only ctx, events and commands
│       ├── search.js, search-results.js, bookmarks.js, search.css     # Find panel, Find in Files, results panel, bookmarks and marks
│       ├── text-tools.js, column-editor.js, clipboard-history.js, converters.js, hashes.js, text-tools.css   # Text tools, converters, hashes, output panel
│       ├── view.js, encoding.js, themes.js, outline.js, settings-panel.js, view.css, themes.css   # View toggles, encoding/EOL pickers, extra themes, outline, settings dialog
│       ├── tabs.js, files.js, sessions.js, compare.js, macros.js, tabs.css, compare.css   # Tab menu/pins/colors, reload/watch/autosave/recent, named sessions, diff view, macros
│       └── ai-model.js, ai-models.js (Manage Models dialog), ai-rewrite.js (Check Grammar / Rewrite with diff preview and Apply), ai-chat.js + ai-chat.css (Bob: floating draggable chat icon and pop-up, AI job plumbing, dispatch), ai-chat-tools.js (the chat tool registry `CodePadChatTools`: web-answer (kit.answerWithWeb), edit-file, create-file, extract-to-file, answer, append-content, find-replace, remove-tags, transform-content, write-content, summarize-content, cancel-summary, clear-summary-cache, rename-file, delete-file, save-file, read-file, duplicate-file, list-files, open-file, close-file; also exposes `kit`, the cards and AI steps shared with the slash commands), ai-chat-web.js (`CodePadChatWeb`: Bob's web step: status/offer card while the web is off, search/fetch with job id and Stop, error lines per `CpWebCode`, the Web sources card; the `web-answer` tool itself lives in ai-chat-tools.js), ai-chat-slash.js (`CodePadChatSlash`: /web, /search (/google), /read,  '/' and '@' autocomplete popup, reference resolution to open tabs / files of the opened folder via a bounded readDir walk, the slash commands with the Append/Replace confirmation card, the file and folder commands /create, /mkdir, /delete, /rename, /duplicate, /list, /open, /close, /save, /empty, '@' in normal messages), spellcheck.js (squiggles and quick fixes), autosuggest.js, ai-suggest.js, ai-summary.js, ai-learning.js (learning on/off, manage, erase commands and dialog), markdown-preview.js/.css (rendered Markdown in Read Mode, DOM + textContent only: Contents list, per-level heading colors, colorized code, colorful Mermaid diagrams rendered locally, local images via `md:image`), map-panel.js/.css (top-level Map menu between AI and Macro, command `view.map`: full-area mind map of the active document built by `CodePadMindMap`, pan/zoom, collapse, filter, export SVG/PNG), versions.js (File > Save Version / Version History: restore in one undo step, compare in the diff view), grammar-online.js (AI > Check Grammar Online: LanguageTool findings as squiggles and quick fixes), ai.css   # AI status/download/gate, word dropdown, ghost text, summaries (load in this order)
├── vendor/
│   ├── xlsx-0.20.3.tgz # Official SheetJS CE release, installed as a file: dependency
│   └── nlc-stub/       # Empty package that npm overrides substitute for unused node-llama-cpp GPU/arch packages
├── .github/workflows/build.yml  # CI: builds Windows/macOS/Linux installers
├── SHARE.md            # How to build, distribute and install CodePad per OS
└── .claude/            # Project docs for Claude (CLAUDE.md, ARCHITECTURE.md, SETUP.md, .claudeignore, plans/, research/, docs/)
```

## Local AI

```text
Renderer (ctx.ai)  --ai:* IPC-->  main: aiIpc.js --> modelDownloader.js (net, fs, SHA-256)
   <-- ai:event ----                              --> aiEngine.js --spawn--> utilityProcess aiWorker.js
                                                  --> summaryCache.js         node-llama-cpp, summarizer.js, no network
```

All model downloading is in main (`modelDownloader.js`); the worker has a network kill-switch and the renderer has no network. `main.js --install-model [--silent]` runs only the downloader (optional progress window `renderer/install/`, `preloadInstall.js`, channels `install:progress`/`install:cancel`) and exits with a code for the installer. The settings `ai.*` and `editor.autoSuggest` are in the shared schema; main gives aiIpc a settings view where `ai.autoDownload` is false until `ai.setupPrompted` is true (first-launch gate answered).

## Tab kinds

A text tab over 20 MB is a large tab (`tab.large`, model = the current window, `ctx.large` capability API from `renderer/core/largeTabs.js`); whole-document features check `ctx.large.isLarge` and the command tables carry a `large: 'ok'|'off'` gate enforced in `core/commands.js`. IPC `large:open/window/locate/commit/undo/redo/find/count/cancel/save/saveAs/refresh/close` (+ `large:event`), all handle-based. Design: `.claude/plans/large-files.md`.

`text` (Monaco model), document kinds `docx`/`sheet`/`pdf` and the view-only `image` (chosen by extension) and `diff` (compare view, no file, never saved or put in a session). A non-text tab owns a view created by its module (`create({container, bytes | params, ...})`). Every tab has `persist` (pinned, color, readOnly, bookmarks, monitor; not on `diff`) and `diskStat` (mtime/size of the last read or write, used by file watching).

## Commands and menu

Command tables in `shared/commands/*.commands.js` -> `menuBuilder.js` (main) builds the native menu and applies `keybindings` overrides -> a click sends `command {id}` to the focused window -> `app.js` calls `CodePadCommands.execute(id)` -> the `run(ctx)` registered by `app.js` or a feature module. `commands:table` returns the table with effective accelerators for the palette and shortcut mapper. The menu is rebuilt when settings or the recent-files list change.

## Feature context

`app.js` builds the frozen `ctx` (tabs, text helpers, files, settings, status (set, addItem), clipboard, ui, panels, commands, themes, events, session, app, ai, libs; tabs also has contributeMenu/exportBytes) and calls every feature's `init(ctx)` once after Monaco exists. Events (`tab:*`, `session:*`, `settings:changed`, `theme:changed`, `folder:changed`, `file:changedOnDisk`, `editor:created`, `layout:changed`) flow through `CodePadBus`. Panels (explorer, search, documents on the left; results, outline, clipboard, output at the bottom) are registered with `CodePadPanels`; visibility, active panel and sizes live in `ui.*` settings.

## IPC overview

File access only via `handle()`-guarded IPC in `main.js` (sender check: the main frame of a registered window; typed handlers are `(target: AppWindow, ...args)` and use `target.access`, the window's `AccessScope`), delegating to `fileAccess.js`: `fs:read/write/readBinary/writeBinary/readDir/stat/isSameFile/hash`, `md:image` (markdown tab path + reference; main resolves it, `mdImage.js`), `fs:dropped` (one-way, from the preload's trusted drop event; main approves and opens), `shell:reveal`, `dialog:*` (openFiles, openFolder, saveAs, confirmClose, newFolder), `files:*` (create, newFile, mkdir, rename, trash, move, copy, moveEntries: Explorer file management, folder-scoped, see `chatFiles.js`/`fileTransfer.js`), `folder:close` (forgets the opened folder, keeps open tabs' files approved, cancels Find in Files), `encoding:list/check`, `settings:get/set`, `commands:table`, `recent:*`, `macros:*`, `session:*`, `sessions:*`, `search:start/cancel`, `watch:add/remove`, `window:*` (incl. `window:new`, `window:info`), `app:info`, `ai:*` (registered by aiIpc.js: getStatus, model:download/pause/resume/cancel/delete/checkConnection, suggest, suggest:cancel, summarize, summarize:cancel, summaryCache:clear; `ai:chat:start` accepts an optional `webContext` block, ≤24000 chars), `web:search` (query, {maxPages, charBudget, jobId}) / `web:fetch` (typed URL or `{result: n}` of the window's last search) / `web:cancel` (jobId) / `web:status` ({enabled, available (Obscura), searchAvailable, searxng, consented}) (webTool.js, per window; consent dialog and setting checked in main). `settings:set` passes through `confirmWebSettings` in main.js (native Allow/Cancel before a new `web.searxngUrl` is stored). Events to the renderer (each to one window unless noted): `command` (focused window), `open-paths` (approved files and an optional approved `folder`), `search:event`, `watch:event`, `large:event`, `ai:event` (model/engine/models/pull broadcast, job events to the job's window), `settings:changed` (broadcast), `request-close`. The renderer calls `ready()` after session restore so command-line files open last.

## Data in userData

`settings.json`, `recent.json` (signed), `macros.json`, `window-state.json` (last closed window's bounds), `session.json` (signed, the primary window only), `sessions/<id>.json` (signed), `store.key` (HMAC key), `summary-cache.json` (summary text only), `models.json` (signed model list), `secrets.json` (encrypted API keys), `models/` (AI model, `model.json`, `.part`, `download.lock`), `web-tmp/` (per-call working directories of the Obscura child processes, emptied at the first web call of a session and on quit). Delete a file to reset it.

## Flow notes

Windows: one process (single-instance lock) holds any number of windows in a registry keyed by webContents id (`AppWindow`: BrowserWindow, its `AccessScope`, file watcher, close-flow flags, pending opens, `ownsSession`). Large files, Find in Files and AI jobs are owned by that id; nothing approved in one window is reachable from another. File > New Window (`window.new`, `window:new`) opens an empty window; `codepad <folder>` from another launch opens a new window with that folder, files open in the focused window (`second-instance`, confirmed natively). Only the first window restores and writes `session.json` (`window:info` tells the renderer); when it closes, the file keeps its state and no other window writes it. Window close is intercepted per window: main sends `request-close`; the session window saves the snapshot (`session:save`) and calls `approveClose`, falling back to per-tab "Save changes?" prompts if the snapshot cannot be written; other windows ask about every unsaved tab. The last window to close stores its bounds in `window-state.json`; new windows cascade from the focused one. The minimum window size is 150x50 (the shell CSS clips instead of overflowing). On startup the renderer loads settings, builds Monaco and ctx, initializes the features, then calls `session:load` and rebuilds the tabs. `renderer/app.js` also holds the content-based language sniffer (`CONTENT_RULES`).

## Modes

Each tab is in Read Mode (`persist.readOnly`, default for disk files) or Edit Mode; commands `tab.toggleEditMode` / `tab.editModeAll`, status item `edit-mode`, event `tab:modeChanged` (emitted by `renderTabs`). Text tabs apply it as Monaco `readOnly`, document views through `setReadOnly?`, Markdown tabs swap Monaco for the preview. The chat services gain `readModeNotice`; edit tools plan on the selection text (or the whole text for an empty file or an explicit whole-file request, `intent.wholeFile`) and apply through `proposeScoped`. Open With: `build.fileAssociations` and `build/installer.nsh` (Windows), `open-file` in `main.js` (macOS), MIME types (Linux).
