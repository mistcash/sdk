# Vite + React example

A wallet app: connect a browser wallet, join the reserve, deposit, withdraw.

```bash
npm install
cp .env.example .env   # fill in the deployment
npm run dev
```

Joining goes through the reserve service at `VITE_RESERVE_SERVICE_URL`: run
`npm run reserve-service` in [`../node`](../node).

## What to copy

- `vite.config.ts`: exclude `@mistcash/sdk` from dependency pre-bundling, so
  its prover worker resolves next to the SDK.
- `src/mist/prover.ts`: `createWorkerProver` with the wasm URL from a `?url`
  import, which makes Vite emit `mist.wasm` as an asset.
- `src/mist/MistProvider.tsx`: one `MistClient` per connected account,
  exposed as `useMist()`. Every action saves the wallet after it runs.
- `src/mist/chain.ts`: reads through the RPC, writes through the wallet.
- `src/mist/identity.ts`: the MIST secret from a `personal_sign` signature.
- `src/mist/storage.ts`: notes and key exchanges in `localStorage`. Clearing
  site data loses them; a production app also backs them up.
