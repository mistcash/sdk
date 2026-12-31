# Prover and contract client

`index.ts` is the package entry. Its exports, and those of `abi.generated.ts`, are the public interface.

| Runs in | Files |
| --- | --- |
| The page or Node process | `index.ts` holds the request and proof types, the public statement and calldata encoders, `loadStarkProver` and `readStarkState`. `withdrawal.ts` quotes a withdrawal. `relay.ts` pays a relayer from a spend. `fields.ts` checks the fields they take. `transport.ts` carries each request to the runtime |
| The browser worker, or the caller's thread when given a `wasm` buffer | `runtime.ts` checks the WASM digest, supplies its imports and runs one JSON request at a time. `worker.ts` puts it behind messages. `timing.ts` measures it. `gpu.ts` hashes and searches nonces on WebGPU |
| Child workers of the browser worker | `pow.ts` searches nonce ranges. Children receive the verified module and a public hash prefix |

`tsup.config.ts` ships `runtime.ts`, `gpu.ts` and `worker.ts` as separate files that load on first use. `test/stark-lazy.test.ts` checks what each one contains.

## What must match core

- `encodeStarkPublic`, `decodeStarkPublic` and `encodeStarkSpend` write the bytes the Chamber and the verifier read. `test/stark.test.ts` compares them with `test/stark-vectors.json`.
- The operations and field names `index.ts` sends are those the WASM parses. It rejects an unknown operation.
- `relayPayload` hashes what `RelayRouter.payload` hashes. `npm run stark:relay` compares them on a local chain.
- Notes, nullifiers, Chamber IDs and user leaves come from the WASM. `test/note-vectors.test.ts` compares them with `test/note-vectors.json`.
- `*.generated.ts`, the vectors and `wasm/` come from core. `npm run sync:stark` and `npm run deployments` write them.
