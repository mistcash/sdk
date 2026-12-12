# Browser STARK spends

This entry point targets a new STwo Chamber with a known verifier and test assets. It has a different spend ABI, hashing scheme and tree layout from existing Groth16 deployments. Never reuse a Groth16 address book, note or witness. No setup key is downloaded. The WASM in this checkout includes the circuit and local verifier.

## Loading a prover

Build with Node 22.12+ using `npm ci && npm run build`. For an app build, copy the package exports `@mistcash/sdk/mist-stark.wasm` and `@mistcash/sdk/stark-worker.js` to your own origin. Serve the worker as JavaScript, the binary as `application/wasm`, and permit workers and WASM in your CSP. Use trusted assets from the same release. The worker gets private inputs. Comparing config IDs checks compatibility but cannot authenticate code.

```ts
import { loadStarkProver, readStarkState, walletOwner } from '@mistcash/sdk/stark'

const prover = await loadStarkProver({
  profile: 'P128C',
  workerUrl: '/assets/stark-worker.js',
  wasmUrl: '/assets/mist-stark.wasm',
  webgpu: true,
})
console.log(await prover.backend()) // inspect kind and fallback reason
```

WebGPU is opt-in. It requires a secure context, a hardware adapter and WebAssembly JS Promise Integration in the worker. If unavailable, the same SIMD128 WASM does the searches. No cross-origin isolation is required. Reuse one instance for sequential requests. Budget about 817 MiB of WASM linear memory on a tested desktop P128C spend, plus browser and host overhead. Call `prover.terminate()` when done. It stops a browser worker even during proving.

The WebGPU backend accelerates the three proof-of-work rounds and large Merkle parent
layers. Look at `timing.rounds` and `timing.merkle` to confirm actual use. Keccak prefixes
and intermediate digests are processed by the GPU. Field values, leaf hashing, FRI folding
and proof verification stay in WASM. Only run this worker on a trusted device.

Node can load the bytes directly. This mode blocks the calling thread during CPU proving.

```ts
import { readFileSync } from 'node:fs'
import { loadStarkProver } from '@mistcash/sdk/stark'

const bytes = readFileSync(new URL(import.meta.resolve('@mistcash/sdk/mist-stark.wasm')))
const prover = await loadStarkProver({ wasm: bytes })
```

## Wallet spend with change

The example uses an open reserve without messaging. Supply a viem public client, a known Chamber proxy, its reserve, the deployed test token, a connected account, and a previously deposited wallet note `input` for 100 base units. Use integer decimal strings for amounts. Keep input notes, output blindings and secrets in private storage. Persist pending outputs before submitting a spend. Only send calldata to the RPC.

```ts
const state = await readStarkState(client, prover, chamber, reserve, deploymentBlock)
if (state.request.users_leaves.length) throw Error('This example requires an open reserve')
const wallet = walletOwner(account)
const base = { chamber_id: state.chamberId, reserve, asset }
const dummy = await prover.note({ ...base, owner: wallet, amount: '0' })
const identity = await prover.identity()
const payment = await prover.note({ ...base, owner: identity.owner, amount: '40' })
const change = await prover.note({ ...base, owner: wallet, amount: '60' })
const output = ({ owner_commitment, amount }: import('@mistcash/sdk/stark').Note) =>
  ({ owner_commitment, amount })
const spend = {
  ...state.request,
  inputs: [input, dummy],
  outputs: [output(payment), output(change)],
  auth_done: false,
} satisfies import('@mistcash/sdk/stark').SpendRequest
const preview = await prover.preview(spend)
if (preview.new_note1 !== payment.note || preview.new_note2 !== change.note ||
    preview.withdraw_amount !== '0') throw Error('Unexpected spend')
const { proof, data, timing } = await prover.prove(spend) // includes Rust verification
if (JSON.stringify(preview) !== JSON.stringify(proof.public_inputs)) throw Error('Statement changed')
const gas = await client.estimateGas({ account, to: chamber, data })
// Check the intended chain, deployed verifier, calldata and gas limits before submitting.
// Submit { account, to: chamber, data } through the wallet and wait for a successful receipt.
```

- For a deposit, construct a fresh `prover.note` for the actual deposited amount net of any fees. Approve the reserve and use `starkChamberAbi` to call `deposit(reserve, BigInt(note.owner_commitment), grossAmount, asset)`. Wait for `NoteAppended`, including any screening delay. Confirm the hash before spending.
- For a withdrawal use `withdraw_to` and set the outputs to total less than the inputs. The difference is the gross withdrawal. The reserve applies its withdrawal rules. Both output commitments must be fresh, even with amount zero.
- For a secret-authorized spend use `auth_done: true` and attach `owner_secret: identity.owner_secret` to the payment and the dummy, both with the matching MIST owner. The builder zeros the unused public owner. The sender of the transaction remains visible.
- For messaging include the sender's registered `ukx` and a never-reused byte `key_index`. Agree on the member key privately. Persist index use across tabs, devices, retries and restarts. Stop before exhaustion and rotate via a fresh registered key. `prover.audit(chamber, input.custody, members, logs)` checks output notes under the supplied custody.
- `readStarkState` reads one block height and reconstructs the notes, users and zkState trees. Supply complete logs starting from deployment. With RPC range caps, fetch ordered chunks yourself and call `prover.trees`, then check all roots, chain, deployment and profile. Recheck after reorgs.
- `prover.verify(proof)` verifies a proof file. `encodeStarkPublic`, `decodeStarkPublic` and `encodeStarkSpend` only check serialization. They do not prove validity or check current nullifiers. The Chamber enforces chain state. P128J is available for local verification and research and exceeds the tested chain's transaction limits.

## Rebuilding from source

After building the package, run `npm run stark:proofs` to replay both profiles' Solidity fixtures, a forged amount and proof mutations through the distributed WASM.

Set `MIST_CORE` to the matching checkout of `mistcash/core` (default `../core`). Install Foundry, Rust nightly-2026-01-15 with the wasm32-unknown-unknown target and Binaryen 132. Use `npm run sync:stark` to regenerate the ABI subset, public vectors, digest manifest and WASM. Use `npm run stark:check -- --rebuild` for a byte comparison and `npm run verify` to check the SDK. See `wasm/stark.json` for the pinned STwo revision, AIR, preprocessed root, profile IDs and binary digest.
