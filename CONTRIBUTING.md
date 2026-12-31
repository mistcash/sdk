# Contributing

Run `npm ci` and `npm run verify` to typecheck, build and test the package.

## Generated files

These files come from a checkout of the contracts and circuits, called core here. Set `MIST_CORE` to its path. Rebuilds require Foundry v1.8.1, Rust nightly-2026-01-15 with the wasm32-unknown-unknown target and Binaryen 132.

| Command | What it does |
| --- | --- |
| `npm run sync:stark` | Regenerates the ABIs, profiles, vectors and WASM. Append `-- --abi-only` for an ABI-only change |
| `npm run stark:check -- --rebuild` | Compares them with core. Without `-- --rebuild` it does not rebuild the WASM |
| `npm run stark:proofs` | Verifies the `P100` corpus and rejects its tampered proofs and forged statements |
| `npm run deployments` | Regenerates the address books. `npm run deployments:check` compares them |
| `npm run stark:relay -- <run directory>` | Deploys a `RelayRouter` on a local devnet, compares `relayPayload` with the contract and relays a private transfer and withdrawals with real proofs |

`wasm/stark.json` records the core commit of the WASM as `builtFrom`. In that core checkout, `e2e/devnet.sh --out` writes `devnet/devnet.json`. The package refuses to build when the two files name different core commits.
