# Next.js example

The [Vite + React](../vite-react) wallet app on the Next.js App Router, with
the reserve's join service as Route Handlers in the same app.

```bash
npm install
cp .env.example .env.local   # fill in the deployment and RESERVE_PRIVATE_KEY
npm run dev
```

## What to copy

- `next.config.ts`: `serverExternalPackages: ['@mistcash/sdk']`, so server
  code loads the SDK's Node prover from `node_modules`.
- `lib/mist/prover.ts`: `createWorkerProver` with
  `new URL('@mistcash/sdk/wasm/mist.wasm', import.meta.url)`, which Turbopack
  and webpack both emit as an asset.
- `lib/mist/MistProvider.tsx`: a client component holding one `MistClient`
  per connected account, exposed as `useMist()`.
- `lib/server/reserve.ts`, `app/api/manager-key`, `app/api/join`: the
  reserve's half of a join. `RESERVE_PRIVATE_KEY` must hold the reserve's
  USERS permission; put your admission check (KYC, invite, session) in
  `app/api/join/route.ts` before it signs.

Only the reserve's routes run on the server. Secrets, notes and proofs stay
in the browser.
