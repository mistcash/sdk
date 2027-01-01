# Changelog

## 0.8.0

The SDK proves, verifies and encodes MIST spends with STwo. Its API is new, so read the [documentation](https://docs.mist.cash/sdk/) before upgrading from 0.6.0. Notes and deployments of 0.6.0 belong to another protocol version and cannot be used.

- **Prover:** `loadStarkProver` runs the Rust prover as WASM in Node or a browser worker, with optional WebGPU. It creates keys and notes, proves, verifies and audits.
- **State:** `readStarkState` rebuilds every tree from event logs and checks it against the Chamber.
- **Registration:** a spend carries a messaging key, or `public_spend` as consent to publish it. Every withdrawal is a proof.
- **Relayed spends:** `withRelayFee`, `relayPayload` and `encodeRelay` pay a relayer from the spend.
- **Contracts:** generated ABIs under `@mistcash/sdk/abi`, and the Sepolia address book in `DEPLOYMENTS`.
- **Local devnet:** `npx -p @mistcash/sdk mist-devnet` starts the contracts on Anvil, with mock assets and funded accounts.
