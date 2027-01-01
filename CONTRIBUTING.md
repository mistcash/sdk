# Contributing

Run `npm ci` and `npm run verify` to typecheck, build and test the package.

## Generated files

These files come from a checkout of the contracts and circuits, called core here. Set `MIST_CORE` to its path. The commands need Foundry v1.8.1. WASM rebuilds also need Rust nightly-2026-01-15 with the wasm32-unknown-unknown target and Binaryen 132.

| Command | What it does |
| --- | --- |
| `npm run sync:stark` | Regenerates the ABIs, profiles, vectors, WASM and the core part of `THIRD-PARTY-LICENSES.txt`. Append `-- --abi-only` for an ABI-only change |
| `npm run stark:check -- --rebuild` | Compares them with core. Without `-- --rebuild` it skips the WASM and the licences |
| `npm run stark:proofs` | Verifies the `P100` corpus and rejects its tampered proofs and forged statements |
| `npm run deployments` | Regenerates the address books and the deployment table in `README.md`. `npm run deployments:check` compares them |
| `npm run stark:relay -- <run directory>` | Needs `forge build` in core's `contracts` first. Deploys a `RelayRouter` on a local devnet, compares `relayPayload` with the contract and relays a private transfer and withdrawals with real proofs |

`wasm/stark.json` records the core commit of the WASM as `builtFrom`. In that core checkout, `e2e/devnet.sh --out` writes `devnet/devnet.json`. `npm pack` and `npm publish` fail when the two files name different core commits.

`THIRD-PARTY-LICENSES.txt` lists the third-party code in the package with its licences. `npm run sync:stark` reads the Rust crates, the Rust standard library and the Solidity libraries from core, and needs `rustup component add rust-src` for its toolchain. `npm run licenses` reads the npm code that the last `npm run build` put into `dist`, so run both after a `viem` update. `wasm/stark.json` records the digest of the core part as `licenses`. `npm pack` and `npm publish` fail when that digest, the core commit or the npm part does not match. A licence that `scripts/licenses.mjs` does not know stops the script, so review it before you add it there.
