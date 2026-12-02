/*
 * Builds the bundled Obscura headless browser (Rust, Apache-2.0, vendored in third_party/obscura) for the current
 * platform and stages it in resources/obscura/<platform>-<arch>/ together with a manifest.json holding the sha256
 * of every file. electron-builder ships that directory as resources/obscura/ and afterPack verifies it against the
 * manifest. Run by the dist:* scripts only: `npm run build`, `npm start` and `npm test` never need Rust.
 * Node executes this file directly by stripping the types (Node 22.18+).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Upstream commit vendored in third_party/obscura; keep in sync with third_party/obscura/CODEPAD-VENDOR.md. */
const OBSCURA_COMMIT = 'efe1c95962b33935fe9c53851566211074efe147';

const root: string = path.join(import.meta.dirname, '..');
const sourceDir: string = path.join(root, 'third_party', 'obscura');
const targetDir: string = path.join(root, '.build', 'obscura');
const platformKey = `${process.platform}-${process.arch}`;
const outDir: string = path.join(root, 'resources', 'obscura', platformKey);
const exeSuffix: string = process.platform === 'win32' ? '.exe' : '';
const binaries: string[] = [`obscura${exeSuffix}`, `obscura-worker${exeSuffix}`];

/** Redistributable Visual C++ runtime DLLs an MSVC-built binary may import (never taken from System32). */
const VC_RUNTIME_DLLS: string[] = ['vcruntime140', 'vcruntime140_1', 'msvcp140', 'msvcp140_1', 'msvcp140_2', 'concrt140'];

interface Manifest {
  format: 1;
  obscuraCommit: string;
  platform: string;
  cargo: string;
  rustc: string;
  files: Record<string, string>;
}

function fail(message: string): never {
  console.error(`build-obscura: ${message}`);
  process.exit(1);
}

/** Runs a command and returns its trimmed stdout, or null when it cannot be started or exits non-zero. */
function capture(command: string, args: string[]): string | null {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  return result.error || result.status !== 0 ? null : result.stdout.trim();
}

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Lower-case names (without .dll) from VC_RUNTIME_DLLS that the given PE file imports. */
function importedVcRuntime(file: string): string[] {
  const text = fs.readFileSync(file).toString('latin1').toLowerCase();
  return VC_RUNTIME_DLLS.filter((name) => text.includes(`${name}.dll`));
}

/** Directory with the x64 release Visual C++ redistributable DLLs of the newest Visual Studio, or null. */
function findVcRedistDir(): string | null {
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const vswhere = path.join(programFilesX86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const vsRoot = capture(vswhere, ['-latest', '-products', '*', '-property', 'installationPath']);
  if (!vsRoot) {
    return null;
  }
  const redist = path.join(vsRoot, 'VC', 'Redist', 'MSVC');
  if (!fs.existsSync(redist)) {
    return null;
  }
  const versions = fs
    .readdirSync(redist)
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .reverse();
  for (const version of versions) {
    const x64 = path.join(redist, version, 'x64');
    const crt = fs.existsSync(x64) ? fs.readdirSync(x64).filter((name) => /^Microsoft\.VC\d+\.CRT$/i.test(name)) : [];
    if (crt.length === 1) {
      return path.join(x64, crt[0]);
    }
  }
  return null;
}

/**
 * Copies the Visual C++ runtime DLLs the Windows binaries import next to them (app-local), as upstream's own Windows
 * package does, so the app does not depend on a system-wide VC++ redistributable.
 */
function stageWindowsRuntime(): void {
  const needed = new Set<string>();
  for (const name of binaries) {
    importedVcRuntime(path.join(outDir, name)).forEach((dll) => needed.add(dll));
  }
  if (needed.size === 0) {
    return;
  }
  const redistDir = findVcRedistDir();
  if (!redistDir) {
    fail(`The Obscura binaries import ${[...needed].join(', ')}.dll but the Visual C++ redistributable DLLs were not found (Visual Studio Build Tools, VC\\Redist\\MSVC).`);
  }
  for (const dll of needed) {
    const from = path.join(redistDir, `${dll}.dll`);
    if (!fs.existsSync(from)) {
      fail(`Redistributable DLL missing: ${from}`);
    }
    fs.copyFileSync(from, path.join(outDir, `${dll}.dll`));
  }
}

const cargoVersion = capture('cargo', ['--version']);
const rustcVersion = capture('rustc', ['--version']);
if (!cargoVersion || !rustcVersion) {
  fail(
    'cargo (the Rust toolchain) was not found on PATH. Install it with rustup from https://rustup.rs and open a new terminal.' +
      (process.platform === 'win32'
        ? ' On Windows, rustup also needs the Visual Studio Build Tools with the "Desktop development with C++" workload (MSVC).'
        : '') +
      ' If the build then fails in a dependency with a libclang or CMake error, install LLVM/clang and CMake: upstream' +
      ' CI installs them before building (see third_party/obscura/CODEPAD-VENDOR.md).',
  );
}
if (!fs.existsSync(path.join(sourceDir, 'Cargo.toml'))) {
  fail(`The vendored Obscura source is missing: ${sourceDir}`);
}

// OBSCURA_VERSION keeps the embedded version independent of the CodePad checkout (upstream's build.rs would
// otherwise run git in the surrounding repository and embed its commit).
//
// On Windows the MSVC linker prints LNK4098 (V8's static C runtime next to Rust's); it is harmless, upstream's, and the
// link succeeds, so rustc's `linker_messages` lint is allowed instead of changing how the binaries are linked.
const rustFlags = process.platform === 'win32' ? [process.env.RUSTFLAGS, '-A linker-messages'].filter(Boolean).join(' ') : process.env.RUSTFLAGS;
const build = spawnSync('cargo', ['build', '--release', '--locked', '-p', 'obscura-cli', '--bins'], {
  cwd: sourceDir,
  stdio: 'inherit',
  env: { ...process.env, ...(rustFlags ? { RUSTFLAGS: rustFlags } : {}), CARGO_TARGET_DIR: targetDir, OBSCURA_VERSION: `codepad-${OBSCURA_COMMIT.slice(0, 7)}` },
});
if (build.status !== 0) {
  fail('cargo build failed (see the output above).');
}

const releaseDir = path.join(targetDir, 'release');
for (const name of binaries) {
  if (!fs.existsSync(path.join(releaseDir, name))) {
    fail(`cargo did not produce ${path.join(releaseDir, name)}.`);
  }
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const staged: string[] = [...binaries];
for (const name of fs.readdirSync(releaseDir)) {
  if (name.toLowerCase().endsWith('.dll') && fs.statSync(path.join(releaseDir, name)).isFile()) {
    staged.push(name);
  }
}
for (const name of staged) {
  const to = path.join(outDir, name);
  fs.copyFileSync(path.join(releaseDir, name), to);
  if (process.platform !== 'win32') {
    fs.chmodSync(to, 0o755);
  }
}
if (process.platform === 'win32') {
  stageWindowsRuntime();
}

const files: Record<string, string> = {};
for (const name of fs.readdirSync(outDir).sort()) {
  files[name] = sha256(path.join(outDir, name));
}
const manifest: Manifest = {
  format: 1,
  obscuraCommit: OBSCURA_COMMIT,
  platform: platformKey,
  cargo: cargoVersion,
  rustc: rustcVersion,
  files,
};
fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`build-obscura: staged ${Object.keys(files).join(', ')} in ${outDir}`);
