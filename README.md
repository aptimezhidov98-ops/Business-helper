# Business Helper

Early local foundation (A1), not a public release. Russian-language PWA for local workspace setup and module navigation.

- Node.js 24+
- `npm ci --ignore-scripts`
- `npm test`: domain, simulated IndexedDB and service-worker routing tests.
- `npm run build`: type checking and static production bundle.
- Browser scenario: serve `apps/web/dist` over localhost; run `npm run test:browser` with `APP_URL` set to the local address and a compatible Playwright Chromium installed (or `CHROMIUM` pointing to an available executable).

Actual browser and native-device acceptance remain pending. Order, finance, server, integration and payment modules are not implemented at this stage. No online account or external service is required for the local foundation.
