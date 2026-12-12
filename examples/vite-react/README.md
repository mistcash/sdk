# Vite + React wallet

[Run the local wallet](../shared/README.md) from this directory. Copy
`.env.example` to `.env`. [The Vite entry](src/main.tsx) passes three public
addresses to the [wallet](../shared/Wallet.tsx). Vite serves the worker
and WASM as static assets.
