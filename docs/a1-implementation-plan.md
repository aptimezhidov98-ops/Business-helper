# A1 — Local application foundation

**Goal:** A usable, offline-capable local workspace shell, isolated from the earlier demonstration.
**Architecture:** pure TypeScript workspace rules; explicit IndexedDB repository; React/Vite presentation; app-shell offline cache. One local business in the free foundation. No external accounts, cloud, payments, posting, or real customer data.
**Design basis:** approved private detailed product plan, §15 A1 and latest UX acceptance. The approved visual prototype stays separate and unmodified.

## Tasks
- [ ] A1.1: domain rules (six profiles, four layouts, empty initial state, create named workspace, module settings, isolated demo, stable selection). `packages/domain/src/workspace.ts`, `tests/workspace.test.ts`; invalid profile/name/module, hidden navigation, recreation and state validation.
- [ ] A1.2: versioned persistence; `apps/web/src/local-store.ts`, `tests/local-store.test.ts`; validate snapshots, transactional write/read/error without false success, stale writes and unsupported version cannot overwrite existing data. Separate demo data; no import of the old demo localStorage. Provide downloadable backup and preview before restore.
- [ ] A1.3: responsive setup and navigation; `apps/web/src/App.tsx`, `apps/web/src/style.css`, `apps/web/src/main.tsx`; initial choice new business/demo, only name/profile required, four editable themes, profile-oriented modules, settings and explicit pending/saved/error status, prevent action on failed save. Empty pages honestly state coming later, no fake module data in actual workspace. Keyboard/narrow screens, clear labels and context. Verify with browser tests.
- [ ] A1.4: installable PWA entrypoint and offline shell; manifest/icons, service worker limited to own static assets, cache version, no private data in cache, fallback offline after initial successful load. Verify real browser reload, failed save and offline, then document native Android/Windows manual gaps.

## Acceptance
Tests first (RED expected missing behavior, then GREEN). Typecheck, build, targeted browser checks, whole suite and independent review. No claims regarding later modules, real Telegram, native device testing or measured savings. Source versions fixed; dependency provenance inspected; no secrets or business strategy in public repo. Publish only tested work on a branch; initial empty repo handling must not overwrite remote content.
