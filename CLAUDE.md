# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
cd worker
npm test            # Unit tests (vitest)
npm run typecheck   # Type checking for the Worker and the Mini App
npm run build:web   # Compile the Mini App (wrangler deploy / dev run this automatically)
```

## Documentation

Docs are English first, with a Traditional Chinese (Taiwan) copy: `README.md` / `README.zh-TW.md` and `DEPLOYMENT.md` / `DEPLOYMENT.zh-TW.md`. A change to one updates the other in the same commit. Code comments, test names and operator-facing output (CI logs, `/debug/health`) are in English. Text shown to Telegram users lives in the dictionaries in `worker/src/i18n.ts` and `web/src/i18n.ts`, with a Traditional Chinese (`zh-TW`) and an English (`en`) entry for every string; add or change both together. Docs quote that text in Chinese with an English gloss.

## Git conventions

Commit subjects and PR titles follow **Conventional Commits**: `type(scope): imperative description`, lowercase after the colon, no trailing period, subject ≤72 chars.

- Types in use: `feat`, `fix`, `chore`, `ci`, `docs`, `refactor`.
- Scope is optional and names an area rather than a file, e.g. `api`, `webhook`, `admin`, `web`, `deps`.
- The body carries the _why_.
- Every PR follows `.github/pull_request_template.md` and names its issue in the description on its own line: `Closes #N` when it completes the issue, `Part of #N` when it is one step of a larger issue, or `No-issue` when none applies.

Pushing to `main` deploys to Cloudflare through GitHub Actions (`.github/workflows/ci.yml`).
