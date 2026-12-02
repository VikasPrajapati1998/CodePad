# CodePad Setup

Requires Node.js 22.18+ (the build script is TypeScript run directly by Node) and npm.

```text
npm install        # installs electron, monaco-editor, document-editor libraries, electron-builder
npm start          # compiles TypeScript (src/ -> dist/) and runs in development
npm run build      # compile only (tsc for the main and renderer projects, then copy html/css/icon into dist/)
npm run typecheck  # tsc --noEmit for both projects
npm run dist:win   # installers/Windows: NSIS installer + portable .exe
npm run dist:mac   # installers/MacOS: .dmg + .zip, Intel + Apple Silicon (must be built on macOS)
npm run dist:linux # installers/Linux: AppImage + .deb (best built on Linux)
```

Dependency versions are pinned exactly; `npm install` creates `package-lock.json` (keep it committed) and `npm audit` checks for known vulnerabilities. Packaged builds have DevTools disabled and Electron fuses flipped by `src/scripts/afterPack.ts` (compiled to `dist/scripts/afterPack.js`).

Document editing libraries (all pinned): `pdfjs-dist` 6.4.299 (ESM + module worker, loaded locally), `@cantoo/pdf-lib` 2.11.1, `@pdf-lib/fontkit` 1.1.1, `mammoth` 1.13.0, `docx` 9.14.0 and SheetJS `xlsx` 0.20.3. SheetJS is installed from the vendored `vendor/xlsx-0.20.3.tgz` (`file:` dependency) because npm's `xlsx` package is stuck at a vulnerable 0.18.5 and remote tarballs are disabled in this npm config. Packaging picks the needed library files through `build.files`; the installer grows by roughly 8 MB.

Tests: `npm test` builds and runs the `src/tests/*.test.ts` suites with Node's built-in runner (`node --test`, no extra dependency). They are offline and deterministic and cover the document model, operations, chunker, chat intents, chat text shaping, personal learning and the grammar response parser.

Spelling: `nspell` 2.1.5 and `dictionary-en` 4.0.0 (both pinned; `is-buffer` comes with nspell) provide the offline spell check. dictionary-en is ES-module only, so `spellcheck.ts` reads its `index.aff`/`index.dic` with fs; the files are listed in `build.files`. Run `npm install` after pulling this change.

Encodings: `iconv-lite` 0.7.3 (pinned) powers the non-Unicode encodings. It is used only by the main process and the search worker, and it needs `node_modules/iconv-lite/**` and `node_modules/safer-buffer/**` in `build.files` (already listed, together with `shared/**` and the main-side modules).

Local AI: `node-llama-cpp` 3.22.1 (pinned) runs Qwen3-0.6B in an Electron utility process. Its prebuilt engine packages (`@node-llama-cpp/win-x64`, `mac-arm64-metal`, `mac-x64`, `linux-x64`; CPU, plus Metal on Apple Silicon) are N-API addons, so no Electron rebuild is needed (`build.npmRebuild: false`). Nothing is built or downloaded at install or run time:
- `package.json` sets `config.nodeLlamaCppPostinstall` to `skip` (node-llama-cpp reads it; a project `.npmrc` key made npm warn about an unknown config); CI sets `NODE_LLAMA_CPP_SKIP_DOWNLOAD=true`.
- `package.json` `overrides` map the unused GPU/other-arch engine packages to the empty `vendor/nlc-stub` (saves about 650 MB of CUDA/Vulkan downloads; if npm rejects it, remove those entries). The override `"simple-git": "4.0.2"` replaces a transitive dependency of node-llama-cpp that has an `npm audit` advisory (`npm audit` reports 0 vulnerabilities).
- `build.files` lists node-llama-cpp's production dependency closure explicitly (one `node_modules/<pkg>/**` line each); recompute it when node-llama-cpp is upgraded. Per-OS `files` ship only the engine package of the target (the `${arch}` macro); `scripts/afterPack.js` fails the build unless exactly that package, with its `llama-addon.node`, is present and `llama/gitRelease.bundle` is absent.
- macOS x64 builds on an Apple Silicon machine (and the CI macOS job) need `npm install --no-save --ignore-scripts --os=darwin --cpu=x64 @node-llama-cpp/mac-x64@3.22.1` after `npm install`, because npm skips it on arm64. `build/entitlements.mac.plist` (JIT, unsigned memory, no library validation) is used for signing.
- Installers grow by about 13-18 MB (installed about 40-45 MB). The model is not in any installer.

AI model: the model manager (main process, `modelDownloader.js`) downloads `qwen3-0.6b-q4_k_m.gguf` (522,640,096 bytes, pinned SHA-256) into `userData/models/` (backup: Hugging Face Q8_0, 639,446,688 bytes), with `model.json` marking a verified file. It needs about 600 MB free. To remove it, use AI > Delete AI Model or delete the `models` folder; copying the folder (`.gguf` + `model.json`) to another computer installs it offline.

Installer behaviour: the Windows NSIS installer (`build/installer.nsh`, INetC plugin) probes the model server before writing any file (Retry/Cancel), then runs `CodePad.exe --install-model [--silent]` as the real user (Abort/Retry/Ignore on failure) and removes `models/` on uninstall. `--install-model` exit codes: 0 ready, 2 cancelled, 3 offline, 4 integrity, 5 disk space, 6 locked by another process for 30 min, 1 other; silent installer error levels: 5 no internet, 6 aborted after model failure, 7 installed without the model. The .deb pre-install script (`build/linux/deb-preinst.sh`) checks internet access with curl/wget and aborts without it. macOS, AppImage and the Windows portable build download on first launch. `NOTICE` (shipped) lists the model and engine licenses.

User data lives in Electron's userData folder: `settings.json`, `recent.json`, `macros.json`, `window-state.json`, `session.json`, `sessions/`, `store.key`, `summary-cache.json` (AI summaries) and `models/` (AI model). Delete a file (or the folder) to reset it. An old unsigned `session.json` from an earlier version fails the integrity check once; only untitled text is restored from it.

Command line: `CodePad file1 file2` opens files (also from a second instance), `-n<line>` jumps to a line in the first file (`-n42`), `-nosession` skips restoring the previous session once. A folder argument opens that folder (`codepad .`); in a running instance it opens a new window, files go to the focused window.

`codepad` command (launchers in `build/bin/`, shipped by `win.extraFiles`, `mac.extraResources`, `linux.extraFiles`; `afterPack` checks them and sets mode 755):
- Windows (NSIS installer): `<install dir>\bin\codepad.cmd`; the installer appends `<install dir>\bin` to the per-user PATH (`HKCU\Environment`) and the uninstaller removes it (not on updates). A PATH at the NSIS string limit is left unchanged and the installer says to add the folder by hand. Open a new terminal after installing. The portable build has no command; call `CodePad.exe .` directly.
- macOS: `ln -s /Applications/CodePad.app/Contents/Resources/bin/codepad /usr/local/bin/codepad` (may need `sudo`), or link it into `~/bin` / `~/.local/bin` on your PATH.
- Linux (.deb): the package links `/usr/bin/codepad` to the app binary, which runs in the foreground. For the detached launcher run `ln -s /opt/CodePad/bin/codepad ~/.local/bin/codepad` (on most distributions `~/.local/bin` comes before `/usr/bin`). AppImage: `nohup ./CodePad-*.AppImage . >/dev/null 2>&1 &`.

Windows and window size: `userData/window-state.json` keeps the size, position and maximized state of the last closed window (delete it to reset).

Code signing (recommended before distribution): set `CSC_LINK` and `CSC_KEY_PASSWORD` for Windows/macOS certificates, and `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` for macOS notarization (read by electron-builder from the environment; never commit them).

Installers should be built on their target OS. No environment variables are required. `asar` is disabled so Monaco web workers can load from `file://`.
