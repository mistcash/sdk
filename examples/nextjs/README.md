# Next.js wallet

[Run the local wallet](../shared/README.md) from this directory. Copy
`.env.example` to `.env.local`. [The App Router page](app/page.tsx) passes
three public addresses to the [client component](../shared/Wallet.tsx).
Next.js transpiles the shared package and serves its worker and WASM as
static assets. The server needs no wallet or administrator key.
