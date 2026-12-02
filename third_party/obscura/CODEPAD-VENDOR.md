# Obscura, vendored for CodePad

- Project: Obscura, a headless browser written in Rust (upstream `h4ckf0r0day/obscura`)
- Source: https://github.com/h4ckf0r0day/obscura (CodePad vendored a fork clone with identical content)
- Pinned commit: `efe1c95962b33935fe9c53851566211074efe147`
- License: Apache-2.0 (`LICENSE` in this directory; the shipped notice is in the root `NOTICE`)
- Vendored on: 2026-12-02
- Build: default features only (no `stealth`, no `render`), see `scripts/build-obscura.mts`

The upstream source files are unmodified. This file is the only addition.

## Removed from the upstream tree (not needed to build the binaries)

`.git`, `.github/`, `assets/` (screenshots), `docs/`, `scoop/`, `skills/`, `tools/`, `scripts/` (upstream CI helpers),
`Dockerfile`, `AGENTS.md`, `CONTRIBUTING.md`.

Kept: `Cargo.toml`, `Cargo.lock`, `crates/` (every workspace member, including render-only ones, because
`Cargo.toml` lists them), `vendor/` (taffy, cosmic-text, wreq-util), `.cargo/`, `render-repros/` (referenced by a
test in `obscura-render`), `deny.toml`, `.git_archival.txt` (read by `crates/*/build.rs`), `.gitignore`,
`.gitattributes`, `LICENSE`, `README.md`, `SECURITY.md`.

## Build prerequisites

The Rust toolchain (rustup, https://rustup.rs) and, on Windows, the Visual Studio Build Tools with the
"Desktop development with C++" workload. Upstream's own release workflow additionally installs `cmake`, `clang`,
`libclang-dev` and `llvm-dev` on Linux, sets `LIBCLANG_PATH` on macOS and Windows (LLVM), and builds each macOS
architecture natively because V8 snapshots are architecture specific. The first build compiles V8 and takes a long
time.

## Updating

1. Clone the wanted upstream commit (shallow is enough) outside the repository.
2. Replace this directory with its working tree (without `.git`), remove the same paths as above and keep this file.
3. Update `OBSCURA_COMMIT` in `scripts/build-obscura.mts`, the pinned commit above and the commit in `NOTICE`.
4. Run `npm run build:obscura` (uses `--locked`, so a changed `Cargo.lock` must come from upstream) and re-test
   CodePad's web tool against the new binary.
