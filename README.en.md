# local-sync

Sync Yjs / Loro documents into storage you already own — Gist, a Git repository, or plain files — without running a server.

[中文 README](./README.md) is the canonical, more detailed version (it carries the full measurement logs). This English file covers the same API and decisions in a shorter form.

[![ci](https://github.com/xyykmkefke/local-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/xyykmkefke/local-sync/actions/workflows/ci.yml) [![pages](https://github.com/xyykmkefke/local-sync/actions/workflows/pages.yml/badge.svg)](https://xyykmkefke.github.io/local-sync/app/) [![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

## Status

Working library, `0.0.1`, not published to npm. 135 tests, CI on Windows + Ubuntu across Node 20 / 22 / 24, and a 15+30-minute multi-writer soak with injected outages that ends with all three writers and a fresh reader holding every entry.

Live demo: <https://xyykmkefke.github.io/local-sync/app/> — a small PWA that syncs a list through the real engine.

## Requirements

Node ≥ 20 for the Node side. In the browser it is plain ESM: no build step, no framework, no server.

## Install

The package name `local-sync` is taken on npm by someone else, so `npm i local-sync` installs the wrong code. Use one of these instead:

```bash
npm i github:xyykmkefke/local-sync     # straight from the repo
npm i /path/to/local-sync-0.0.1.tgz    # a tarball built by `npm pack`
npm i /path/to/local-sync              # a local checkout, for hacking on it
```

TypeScript users get hand-written declarations for all 15 subpath exports; `npm run types:check` compiles a real usage sample in strict mode.

## Three-line usage

```js
import { createSync, createYjsAdapter, createFileBackend } from 'local-sync'

const adapter = createYjsAdapter()                     // peerId per document/tab
const backend = createFileBackend({ dir: './store' })  // or createGistBackend / createRepoBackend
const sync = createSync({ adapter, backend, owner: 'device-a' })

await sync.syncOnce()   // pull, merge, push if needed
```

Every backend and both adapters are also importable from their own subpath (`local-sync/doc/yjs`, `local-sync/backends/file`, …) if you prefer narrower imports.

The sync layer only needs six adapter methods (`apply`, `snapshot`, `commit`, `version`, `deltaSince`, `state`/`size`), so swapping Yjs for Loro changes one import, not the call sites.

## Which backend

| Situation | Backend | Why |
|---|---|---|
| One device, or several people editing at different times | Gist | 4–5 requests per sync (5 with changes, 4 without); multi-file PATCH is atomic; a lease is enough |
| Multiple devices may write concurrently | Git repository | server-side `sha` precondition (409/422) + blob sha check afterwards; 3 requests / 1 commit for a write, 2 when nothing changed; no lease file |
| You already have a repo | Git repository | snapshot lives in a `basePath` subdirectory next to your code |
| Local demo, offline only | Files | zero network |

The library does **not** auto-switch by writer count: it cannot see the true number of writers, and switching backends silently changes where data lives. Each backend reports `hasCas`, and `sync.status` exposes it so the UI can say "lease (no CAS)" vs "CAS, no lease" instead of leaving users to guess.

## Offline behaviour

Local edits never wait for the network. In the demo app they go into an outbox, the panel shows "N pending", and they are pushed in order when connectivity returns — retries use 5→10→20→40→60s backoff and only drop items after a successful push. `syncOnce()` itself never retries; callers decide (see `src/retry.js` and `local-sync/retry`).

## Multi-writer soak

`npm run soak -- --seconds 900` starts three **separate processes** writing into one file-backend directory, with injected latency and 4–9 second "network down" windows. It then forces convergence and has a brand-new "device" read the directory once.

Baseline on Windows: 15 minutes → 5,082 entries, 79 outages, three writers and the reader all at 5,082; 30 minutes → 9,993 entries, 167 outages, same result, snapshot 566 KB (chunked mode). Details, error-code breakdown, and the three bugs this harness caught are in [`docs/可靠性-多写者长跑-2026-12-03.md`](./docs/可靠性-多写者长跑-2026-12-03.md) (Chinese). Nightly workflow: 10 minutes, `soak.yml`.

It is not a performance benchmark: latency is injected and the "busy" share depends on writer pacing. It proves "nothing is lost", not "how many writers it can take".

## Examples

- [`examples/node-cli/`](./examples/node-cli/) — a runnable list CLI over the file backend, no token needed; covered by a test that runs it in separate processes.
- [`examples/browser/`](./examples/browser/) — a minimal page using `localStorage` as the cloud; verified by a real Edge run (`npm run shot:example`, screenshots in `docs/img/example-browser*.png`).

## Docs

All measurement logs are in `docs/` (Chinese): engine size study, Git backend request counts, chunking + status panel, migration guide, Pages demo, and the soak report. Each number quoted above has a corresponding file there.

## Security / license

Tokens only live in the caller and, for the demo, in the browser's own `localStorage`; nothing is proxied through a server. Report vulnerabilities privately — see [SECURITY.md](./SECURITY.md). MIT, see [LICENSE](./LICENSE).
