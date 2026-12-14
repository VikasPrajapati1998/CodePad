# CodePad

A fast, lightweight code and text editor for all kinds of files, powered by the Monaco editor. Runs on Windows, macOS and Linux.

## Features

- Tabs, file/folder open, folder tree sidebar, drag-and-drop of files onto the window, and CodePad in the Windows/macOS/Linux "Open with" list (installed builds)
- **Read Mode and Edit Mode:** every file opens in Read Mode (View > Edit Mode (This Tab), `Ctrl+Alt+E`, the Read/Edit Mode item in the status bar or the tab context menu switch it; untitled and empty files start in Edit Mode). Markdown files show a rendered preview in Read Mode and the source in Edit Mode. The AI summarizes, answers and analyzes in both modes (selection or whole file) but changes content only in Edit Mode and only on the selected text; file operations (create, rename, move, save, change language) work in both.
- Syntax highlighting for 80+ languages with auto-detection (by file name, or by content for untitled/unknown files) and manual override
- Find/replace, multi-cursor, minimap, bracket colorization, go to line
- Command palette (`Ctrl/Cmd+Shift+P`) listing every command with its shortcut
- Find in Files (folder search with include/exclude filters, regex, extended mode), Search Results panel, find in open tabs, replace in open tabs, bookmarks and five mark styles
- Text tools: line operations, sorts, case conversion, blank trimming, tab/space conversion, date/time insertion, column editor, clipboard history, JSON/XML pretty/minify/validate, Base64/URL/hex conversion, MD5/SHA hashes
- Encoding picker (Unicode, Western/Central European, Cyrillic, Greek/Turkish/Hebrew/Arabic/Baltic, Chinese, Japanese, Korean, Thai/Vietnamese, DOS), reopen/convert with a lossy-save warning, LF/CRLF/CR line endings
- View: show whitespace/EOL/control characters, indent guides, extra themes (Monokai, Solarized, Zenburn, Obsidian, High Contrast), distraction-free and always-on-top, summary, code outline, settings dialog with shortcut mapper
- Tabs: pin, colors, drag to reorder, tab context menu, close variants, reopen closed tab, document list, recent files, reload from disk, changed-on-disk detection, tail -f monitoring, auto-save, compare two files or a file with disk/clipboard
- Macros (record, play back, run N times, save by name) and named sessions
- Dark and light themes, word wrap
- Open and edit more than text: `.docx` in a rich-text editor, `.xlsx`/`.xls`/`.ods`/`.csv`/`.tsv` in a spreadsheet grid, `.pdf` with in-place text editing (scanned/image-only PDFs open view-only; PDFs are always saved as a new file)
- **Images and diagrams:** image files (png, jpg, gif, webp, bmp, ico, svg, avif) open in a viewer tab (fit, zoom, pan). The Markdown preview (Read Mode) has a clickable Contents list, colored headings and code, colorful Mermaid diagrams (rendered locally) and images (embedded or next to the file; web images are not loaded).
- **Map:** the Map menu (between AI and Macro) shows a mind map of the open file (headings, lists, keys, code structure) in the whole view, locally and without AI; click a node to jump to it, export as SVG or PNG.
- Local AI (runs on your computer): grey "ghost text" suggestions while you type and one-click summaries of text, Word, Excel/CSV and PDF documents (see AI features below)
- Word suggestions while typing (words from all open tabs plus code snippets), always available with `Ctrl+Space`
- Explorer file management: toolbar (New File, New Folder, Refresh, Collapse Folders) and a right-click menu on files, folders and empty space; rename (F2), delete to the trash (Delete, after a confirmation), cut/copy/paste (Ctrl+X/C/V), drag and drop to move (hold Ctrl to copy), multi-select with Ctrl/Shift click, Copy Path, Copy Relative Path and Reveal in the file manager. Open tabs follow renamed or moved files; a deleted file's tab stays open as an unsaved tab. File > New Folder, File > Close Folder. Ctrl+B hides or shows the sidebar.
- Session restore: open tabs, unsaved edits and the opened folder come back after you close and reopen the app
- Unsaved-changes protection when closing a single tab

## AI features

- **Ghost text:** a grey suggestion appears after you pause typing. Accept it with `Tab`, `Ctrl/Cmd+Right` (one word) or `Right Arrow` at the end of a line (press `Esc` first to move normally); `Esc` dismisses it. AI > Suggest Now asks for one immediately.
- **Summaries:** `Ctrl/Cmd+Shift+J` (AI > Summarize Current File, or the tab menu) writes an overview, key points and a "Key facts" list into a new Markdown tab. Dates, numbers, e-mails and links in Key facts are copied from the document, and statements whose numbers are not in the source are removed. Save it like any other file with Save As.
- **Switches:** AI > AI Suggestions (Ghost Text) turns the AI suggestions on or off; AI > Word Suggestions While Typing controls the normal dropdown. More options are under Settings > AI.
- **First run:** the AI uses a small built-in model (Qwen3.5-0.8B, 812 MB) for every task; it is downloaded once, by the Windows installer or on first launch (macOS, Linux, portable). The editor works fully without it; an offline start just shows "AI: not installed". The download resumes after interruptions.
- **Choose the summary model:** AI > Manage Models... lets you add other models for summaries: a local `.gguf` file, a model pulled from the Ollama registry by name (for example `llama3.1:8b`, no Ollama install needed), the free Hugging Face hosted API, Claude (Anthropic), or any OpenAI-compatible API (GPT, Groq, OpenRouter, a custom URL). Pick one with "Use for summaries", disable it, or return to the built-in Qwen3 any time. Suggestions always use the built-in model. API keys are stored encrypted and can never be shown again. Cloud models send the text you summarize to that provider; CodePad asks once per model before the first use, and if a model fails it asks whether to use the default model instead.
- **Bob, the AI chat assistant:** a round icon at the bottom-right (drag it anywhere, double-click to open or close; also AI > Chat with Bob...) takes plain requests: rewrite, restructure or reformat the current file, create a file, extract key points into a new file, rename, duplicate, save, read, open, close, list or delete files, append text, or find and replace. Each operation is a separate tool in the chat. The header of the chat has a "Reading mode" choice (Selected content / Visible page / Whole file, also Settings > AI > Chat reading scope) that decides what the chat reads to answer a question: the selected text, the lines on screen, or the whole file. For the selection and the visible page Bob also reads a table of contents of the whole file (kept in memory, never written into your file), the page before and the page after, then answers about the focus. A text longer than one model request (a long selection or file) is read part by part along its sections, each part knowing the outline and its place in the file, and the answer is built from the notes of all parts. Edits still only change the selected text in Edit Mode. Content edits (rewrite, insert, translate, complete an unfinished text, find and replace, move a paragraph) need Edit Mode and a selection: the chat changes only the selected text (or a file that is still empty, or the whole file when you ask for it explicitly, for example "delete all the content of this file" or "translate @file to French"), in model-sized parts when it is long, and in Read Mode it offers a button to switch to Edit Mode. "Download Chat with Bob (.docx)" (chat header or AI menu) saves the whole conversation with tool, file and mode details for troubleshooting. It uses the same model as summaries. Nothing changes until you click Apply on the proposal card; edits are one undo step, new files and renames never overwrite, and delete moves the file to the trash after a Yes/No question. Files are limited to the opened folder and open tabs.
- **Better writing:** suggestions use the whole surrounding context and end on a complete sentence or statement. Spelling mistakes in plain-text and Markdown files are underlined (offline Hunspell dictionary through nspell, no AI) with quick fixes. AI > Check Grammar Online (free LanguageTool)... checks the selection or file (up to 20,000 characters) with the free public LanguageTool service when the internet is available: it needs no account or key, asks once per session before sending the text, and shows the findings as squiggles with quick fixes. Without internet it says so; the offline spell check and the AI grammar check keep working. AI > Check Grammar and Spelling with AI... and AI > Rewrite / Restructure with AI... send the file or selection to the model chosen in Manage Models, show a before/after diff and change nothing until you click Apply. The built-in model is small; long texts give much better results with an added Claude or GPT model.
- **Web search (opt-in, off by default):** with Settings > Web > "Let Bob search the web" (or AI > Web Search for Bob) on, Bob can search Wikipedia and DuckDuckGo and read the top result pages (or a page you name; pages are downloaded as plain text first and only pages that need JavaScript are opened in the bundled Obscura headless browser, so search keeps working without it; optionally set Settings > Web > `web.searxngUrl` to your own SearXNG server, for example `http://192.168.1.20:8888/`, which is then searched first after you confirm the address), then answer with numbered sources [1], [2] and a "Web sources" card with an Open button per source (the system asks you to confirm the address). Bob notices by itself when a question needs the web (a search request, news, weather or prices, a pasted address, or general knowledge such as "places to visit in Pune" that is not about your open file); when web search is off it only offers a card ("Turn on web search" / "Answer without the web") and sends nothing. Commands: `/web <question or address>`, `/search <words>` (or `/google`, sources only), `/read <address>` or `/read @2` (summary of one page), `/web on` and `/web off`. Stop cancels a running search. Web pages can be wrong; check the sources. CodePad asks once per window and session before anything leaves the computer; local and private network addresses are never opened, pages are limited in number (`web.maxPages`, 1-5) and size (`web.maxCharsPerPage`), and page text is treated as untrusted data, never as instructions.
- **Privacy:** By default CodePad's AI runs entirely on your computer (summaries only leave it if you add and select a cloud model, see above). The only other network use is the one-time download of the AI model file from registry.ollama.ai (or Hugging Face as a backup) when you install CodePad or first use AI; the file is checked against a fixed SHA-256 fingerprint. Nothing you type or open is ever sent anywhere (except search text and page addresses when you allow the opt-in web search). No usage data is collected. Summaries are cached locally (summary text only) and can be cleared (AI > Clear Summary Cache) or turned off (Settings > AI > Cache summaries).

- **AI document assistant (chat):** besides rewriting, the chat inserts text anywhere ("add an example after the second paragraph", "append three points to the list", "prepend a title", "append it to my document"), analyzes a document (structure, duplicate paragraphs, long sentences, passive voice, unfinished text, plus AI suggestions on purpose and missing sections), builds a table of contents, finds duplicates, tells the current date and time of your computer ("what time is it", no AI or web needed), translates, moves paragraphs and whole sections ("move the second paragraph after the fourth"), moves files and creates folders, runs several steps from one message ("rewrite this and then translate it to Hindi"), and streams the answer while it is written (local models). Every change is shown as a diff where each change can be accepted or rejected before Apply. Large files are processed in parts sized for the active model, with the document's outline as context; a failed part can be retried. Answers offer Insert (after the selection, or at the cursor when nothing is selected), Replace selection, Copy, Regenerate, Format (local, no AI: one item per line, repeats removed, short paragraphs), Shorten, Expand and Continue; a one-line answer is formatted automatically on Insert. The chat window can be minimized, maximized and has icon buttons in its header: New chat (+), Delete, Save (name the chat), Download (.docx) and a three-line button that lists all saved chats to reopen or delete them (chats are saved automatically at user level on this computer, without web search text; reopening one restores the conversation Bob remembers), has quick-action buttons and a model selector. To work across files, type `@` in the message box for a pop-up of open tabs and files of the opened folder (`@"my file.txt"` for names with spaces, `@selection`, `@file` for the current file; up to 10 per message; a name that fits several files asks which one), and `/` at the start for commands (not case-sensitive; `/help` lists them with examples): `/copy [@a] [@b] [lines 3-10 | selection]` (chat clipboard, or straight into b), `/paste [@b] | /paste new @name`, `/move @a @b` (text) or `/move @file @folder/` (the file itself), `/new [@name] [text | from @a]`, `/append @a @b`, `/merge @a @b [...] [into @name]` (a new file, merged.txt by default), `/compare @a [@b]` (compare view), `/empty [@file]` (removes all content through the diff card), file and folder commands `/create [file | folder] @name [text]` (also `/mkdir @name`), `/delete @a [@b ...]` (confirmation card, then the system Yes/No; to the trash, open tabs stay open without a file), `/rename @old newname`, `/duplicate @file [newname]` (also `/cp`), `/list [@folder/]` (also `/ls`, with Open buttons), `/open @file`, `/close [@file]`, `/save [@file]`, `/summarize [@a ...]`, `/explain [@a] [question]`, `/rewrite [@a] [instruction]` (AI), `/clear` and `/export`. A change to an existing file always shows a confirmation with the diff and Append / Replace / Cancel (Apply when the file is empty), needs Edit Mode, keeps a version first and is one undo step per file; at most 2 MB is copied per command, Word/Excel/PDF files and large files are refused (except by `/summarize`, which hands them to the Summary tab), and only open tabs and files of the opened folder can be named. File > Save Version / Version History keeps versions of a file for the session (taken automatically before every AI change) and restores or compares them.
- **Personal learning (opt-in):** AI > Learn From My Usage (off by default). The model itself is never retrained; instead CodePad remembers how you react and adapts: ghost-text phrases you accept repeatedly are offered instantly, suggestions you keep ignoring are dropped, thumbs ratings on chat answers and summaries and Apply/discard on grammar and restructure results become short style hints in later prompts (shorter or fuller answers, more conservative corrections), Summary format "auto" picks the format you rate best, and the restructure dialog offers your past wishes. Data is stored only on this computer, signed, in `ai-learning.json` (it contains short pieces of your own text: the end of the text before accepted suggestions and the suggestion). AI > Manage Learned Data lets you switch each feature (ghost text, chat, grammar/restructure, summaries) on or off, write your own sentence for the chat, grammar and restructure prompts, delete single remembered phrases or wishes, and reset the learned hints; AI > Erase Learned Data deletes everything. Old ratings fade (counts are halved after 50 votes), and ghost-text length shrinks or grows with how often long suggestions are accepted.

## Run / Install

```text
npm install
npm start
```

Build an installer with `npm run dist:win`, `dist:mac` or `dist:linux` (they also build the bundled Obscura headless browser, which needs the Rust toolchain; see SETUP.md). Results are in `installers/Windows`, `installers/MacOS` and `installers/Linux`; share those files with others (see SHARE.md). Installers must be built on their target OS (macOS builds on a Mac). Unsigned builds may show an OS security warning on first launch.

## Shortcuts

| Action | Shortcut |
|---|---|
| New / Open / Open folder | `Ctrl+N` / `Ctrl+O` / `Ctrl+Shift+O` |
| Save / Save As / Save All | `Ctrl+S` / `Ctrl+Shift+S` / `Ctrl+Alt+S` |
| Close tab / Close all / Reopen closed tab | `Ctrl+W` / `Ctrl+Shift+W` / `Ctrl+Shift+T` |
| Command palette | `Ctrl+Shift+P` |
| Find / Replace / Go to line | `Ctrl+F` / `Ctrl+H` / `Ctrl+G` |
| Find in Files | `Ctrl+Shift+F` |
| Toggle search results / next / previous result | `F7` / `F4` / `Shift+F4` |
| Toggle bookmark / next / previous | `Alt+F2` / `Alt+F3` / `Alt+Shift+F3` |
| Mark selection (style 1) | `Ctrl+Shift+M` |
| Insert date/time (short / long) | `F5` / `Shift+F5` |
| UPPER CASE | `Ctrl+Shift+U` |
| Column editor | `Alt+Shift+C` |
| Clipboard history | `Ctrl+Shift+H` |
| Record / stop macro, play back | `Ctrl+Shift+R`, `F9` |
| Go to tab 1..8 / last tab | `Ctrl+1`..`Ctrl+8` / `Ctrl+9` |
| Move tab left / right | `Ctrl+Shift+PageUp` / `Ctrl+Shift+PageDown` |
| Next / previous tab | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Explorer / Documents / Outline | `Ctrl+Shift+E` / `Ctrl+Shift+D` / `Ctrl+Shift+Y` |
| Toggle bottom panel | `Ctrl+J` |
| Distraction-free mode | `Ctrl+Shift+F11` |
| Settings | `Ctrl+,` |
| Toggle sidebar / word wrap | `Ctrl+B` / `Alt+Z` |

(`Cmd` replaces `Ctrl` on macOS.) Every menu shortcut can be changed in Settings > Shortcuts; Monaco's own editor shortcuts (Ctrl+D, Ctrl+K chords, F2, F12) cannot.

## Command line

`CodePad --install-model [--silent]` only downloads the AI model and exits (used by the Windows installer; exit codes 0 ready, 2 cancelled, 3 offline, 4 integrity, 5 disk space, 6 locked, 1 other).

`CodePad [files...] [-n<line>] [-nosession]`: open the files (also in a running instance), jump to a line in the first one, or start without restoring the previous session.

`codepad .` / `codepad <folder>` / `codepad <file>` works like VS Code's `code .`: the terminal returns at once and relative paths resolve against the current folder. If CodePad is already running, a folder opens in a new window and files open in the focused window (after a confirmation). The Windows installer adds the `codepad` command to your PATH (open a new terminal afterwards); on macOS and Linux link the bundled script once (see SETUP.md).

## Windows

All windows run in one CodePad process. File > New Window (Ctrl+Shift+N) opens an empty window; each window has its own folder and open files, and a folder or file opened in one window is not accessible from another. Only the first window restores and saves the previous session; closing any other window asks about unsaved changes. Windows can be resized down to just the title bar and remember their size and position.

## Large files

Files over 20 MB (gigabytes are fine) open instantly in large-file mode, always in Read Mode: CodePad keeps the file in the main process and shows about 2 MB at a time, with a scrollbar that maps to the position in the file. Line numbers show `~` until the background index reaches them, then become exact. Go to line / percent / start / end, a streaming Find (next, previous, count, cancel; one line at a time, no multi-line matches) and Reload work on any size. Edit Mode works too: edits are kept apart from the file, undo works across the file, and Save streams the original plus your edits into a temp file in the same folder and renames it over the original (it needs free space for a full copy and refuses if the file changed on disk meanwhile). A file that grows (a log) can be followed to its end.

- Off for large files: word wrap, minimap, folding, outline, bookmarks, spell check, compare, version history, sorting and other whole-file tools, Replace All, Find All and Replace in Open Tabs. AI features work on the selection or, without one, on the lines from the first visible line (a summary reads about 30,000 characters from there). Select All and copy cover the loaded part only.
- Unsaved edits of a large file are not kept in the session: closing or quitting asks to save. Redo of edits inside a window is lost once undo jumps to another part of the file.
- Lines over 10,000 characters are shown in pieces and are view-only; parts with bytes that are invalid in the chosen encoding are view-only. Find in Files still skips files over its size limit.

## Known limits

- Macros record typing, editing keys and CodePad commands; Find/Replace widget actions and mouse actions are not recorded.
- The outline is exact for JavaScript/TypeScript and heuristic (regex) for other languages.
- The folder tree hides symlinks/junctions that point to folders, and a file opened under another spelling or link (different case, `.` segments, symlink) reuses its existing tab.
- Find in Files skips symlinks/junctions, binary files and files over 5 MB (configurable); there is no Replace in Files and no split view yet.
- Encoding detection is automatic for BOM, UTF-16 and UTF-8; other encodings (Shift-JIS, GBK, Windows-1251, ...) are chosen with Reopen with Encoding. Files without a BOM that are not valid UTF-8 open as Windows-1252.
- Saving replaces the file atomically (temp file + rename), so hard links to the file are not kept.

## AI limits

- The model is very small. Code suggestions are often plausible but wrong; it is better at finishing prose and common boilerplate. Summaries of long or technical documents can miss the point or merge sections.
- Expect about 0.5-1.5 s for a suggestion on an ordinary CPU, and 1-2 minutes for a 20-page summary. Apple Silicon is several times faster.
- Memory: the model (about 0.8 GB on disk) is loaded only while the AI is used and unloads after 10 idle minutes (configurable).
- The one-time download needs about 600 MB of free disk (a 640 MB backup file is used if the main source fails). Ollama's registry and Hugging Face are third-party hosts that could move or remove files.
- Scanned (image-only) PDFs have no text to summarize. The summary cache holds summary text, which can contain facts from your documents.

## Document editing limits

- **.docx** is regenerated on save: headers/footers, footnotes, comments, tracked changes, text boxes, page setup and custom styles are not preserved.
- **.xlsx/.csv**: cell styling, charts, images and macros are not written; formulas are kept but not recalculated (Excel/LibreOffice recompute them on open). `.xls`/`.ods` are saved as `.xlsx`.
- **.pdf**: Save As only, the original is never changed. Whiteout hides text but is not redaction. Signatures become invalid on save, and scanned/image-only pages cannot be edited.
