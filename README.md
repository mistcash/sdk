# @mistcash/sdk

Prove and verify MIST payments with STwo under the `P100` profile. Import the generated contract ABIs from `@mistcash/sdk/abi` and use them with viem for deposits, reserve administration and settlement. Use test assets only.

## Run a payment locally

Check out the matching [core](https://github.com/mistcash/core) and SDK revisions in sibling directories. Use Node 22.12 or later. Follow the [core setup](https://github.com/mistcash/core#run-locally) and run these commands from the SDK checkout.

```sh
npm ci
npm run build
(cd ../core && e2e/run.sh --until deploy --keep)
```

Pass the local run directory printed by the runner to the [Node walkthrough](examples/node/README.md). It registers a member, screens a deposit, proves a transfer and withdraws. Use the Chamber proxy address from the generated book. Keep keys and note openings private. Stop Anvil when finished.

The [Vite React](examples/vite-react/README.md) and [Next.js](examples/nextjs/README.md) examples demonstrate the browser worker with a connected wallet.

For network deployments, `npm run deployments` reads the address books under `$MIST_CORE/deployments/stark/`. Rebuild, then use `DEPLOYMENTS[chainId]`. Run `npm run deployments:check` to check the generated addresses. A local run provides its own `book.json`.

## Sepolia

The recorded Sepolia deployment uses a different `P100` config ID. Its verifier and reserves are incompatible with this SDK. Use a matching local deployment for the examples.

| Contract | Address |
| --- | --- |
| `MistSpendVerifier` (`P100`) | `0x32F7403A6490F2F15A072495534CD11926D16875` |
| Chamber proxy | `0x7559bBB08ACAE8232823dF9dc6a91c44E5158e5A` |

Check the book's config ID against `starkConfigIds.P100` before depositing. Read the trees from the matching book's `deployBlock`.

## Load the prover

```ts
import { readFileSync } from 'node:fs';
import { loadStarkProver } from '@mistcash/sdk';

const wasm = readFileSync(new URL(import.meta.resolve('@mistcash/sdk/mist-stark.wasm')));
const prover = await loadStarkProver({ wasm });
try {
  const identity = await prover.identity();
  // Store the owner secret securely before receiving any notes.
} finally {
  prover.terminate();
}
```

In a browser, serve `@mistcash/sdk/stark-worker.js` and `@mistcash/sdk/mist-stark.wasm` from a trusted origin over HTTPS or localhost. Pass their URLs as `workerUrl` and `wasmUrl`. Set `webgpu: true` to request acceleration. The worker then loads `@mistcash/sdk/stark-gpu.js`, so serve it too and pass its URL as `gpuUrl`. Both loaders check the WASM digest before compilation. Deploy the JavaScript, worker, WebGPU module and WASM together.

Importing `@mistcash/sdk` loads the encoders, the profile and the address books. `loadStarkProver` loads the prover runtime: inside the worker in a browser, or from `stark-runtime.js` when given a `wasm` buffer. The WebGPU module loads only with `webgpu: true` on a host that has WebGPU. Bundlers that resolve `new URL(..., import.meta.url)` and dynamic imports emit these files and their URLs without options.

## Profile

A profile fixes the STwo parameters a verifier is keyed on. The SDK proves, verifies and encodes under `P100` only. Call `loadStarkProver(options)` without a profile option and `encodeStarkSpend(proof)` with the proof alone. Both reject profile overrides. The loader checks the WASM config ID. `readStarkState` accepts only a verifier whose config ID and every `profile()` field match `P100`.

| Profile | Blowup | Queries | Query proof of work | Round proof of work | `security_bits` |
| --- | --- | --- | --- | --- | --- |
| `P100` | 16 | 19 | 24 | 0, 0 | 100 |

`security_bits` is STwo's conjectured estimate for the FRI query stage. `starkConfigIds.P100` holds the config ID, and `starkProfiles.P100` holds what the verifier's `profile()` returns. `starkMistSpendVerifierAbi` in `@mistcash/sdk/abi` includes the errors of the verifier and its three modules. Combine it with `starkChamberAbi` to decode a rejected `handleZkp` by name.

## Choose how to spend

The Chamber owner sets `registrationRequired` in the final argument of `registerReserve`. The flag stays fixed when users join or leave. Use `...state.request` from `readStarkState` to pass `registration_required` and the complete `users_leaves` to both `prover.preview` and `prover.prove`.

| Reserve policy | Request fields | What the proof publishes in `auditor_data` |
| --- | --- | --- |
| Either | A nonzero `ukx` and a fresh `key_index` from 0 to 255 | A transaction identifier and the encrypted output details |
| Optional | Omit both key fields | Empty data, even with registered users |
| Required | Omit both key fields and set `public_spend: true` | A zero identifier followed by the output owner commitments, amounts and asset in plaintext |

The prover builds the Merkle path for the supplied key and input owner. Both inputs must belong to that owner. A missing key leaf or incomplete key pair stops the spend. Never reuse a key index with the same `ukx`.

For a public spend, create every real input with `prover.note({ ...spec, blinding: zeroHash })` using `zeroHash` from viem. Leave the dummy's blinding random. An existing note's blinding cannot change. A zero blinding lets anyone link the note to its spend, even if the holder later uses a registered key. Repeating the same owner, amount, asset and custody with zero blinding creates an identical note. Use a fresh owner for each such payment.

## Follow a note

1. Create a note with `prover.note`. Approve the reserve to pull the asset, then deposit through `starkChamberAbi`. Confirm the amount after fees and wait for `NoteAppended`. For a managed reserve, the admin calls `addUser` using `starkReserveAbi`.
2. Call `readStarkState` with logs starting at deployment. It checks the verifier's config ID and full profile, the Chamber ID, the reserve registration flag and all three roots at one block. Combine its request fields with your inputs and outputs. Check `prover.preview` before proving. For secret-authorised spends, leave the public owner field at zero.
3. Call `prover.prove` and send the returned `data` to the Chamber proxy. The prover verifies the proof locally. Check the receipt and resulting notes before recording settlement.
4. A wallet or contract can use `encodePublicExit(note, caller)` to withdraw its own full note without a proof. This reveals the opening and pays the caller subject to fees and the spend pause. The asset cap applies to deposits and proof withdrawals. A public exit can open the entire note above that cap. A blinded secret-owned note at a required reserve needs a registered key and may become inaccessible after removal.

Call `quoteStarkWithdrawal(client, chamber, { kind: 'handleZkp', inputs: preview })` or pass `{ kind: 'publicExit', note, caller }` to check the pause, cap and fee at one block. Check `quote.net` before sending. The fee can change before settlement. A quote neither verifies the note nor guarantees a payout. Sending or simulating public exit calldata reveals the opening.

## Local performance and verification

With WebGPU off, browsers supporting JSPI and at least four logical CPUs can use two to six child workers for the larger nonce searches. Allow the same trusted worker URL in your policy. Helpers use separate memory and receive only the verified module and search parameters. A timeout or invalid result falls back to serial Rust. Node runs serially. The memory counter covers only the prover.

`prover.setup.ms` includes startup and `setup.keyMs` covers key setup in the packaged prover. A proof returns `timing.ms` including local verification, `timing.rounds`, `timing.memoryBytes` and GPU dispatch, transfer and wait counters in `timing.gpu`. The worker populates `timing.phases` for witness construction, proving, encoding, verification and serialisation. Nested phases overlap. Keep timings out of shared logs.

Run `npm run verify` to typecheck, build and test the package. With the matching core checkout, run `npm run stark:check -- --rebuild` and `npm run stark:proofs` to compare the contract ABIs, profiles, vectors and WASM, then verify the `P100` corpus and reject its tampered proofs and forged statements. Rebuilds require Foundry, Rust nightly-2026-01-15 with the wasm32-unknown-unknown target and Binaryen 132. Set `MIST_CORE` for a different source path. Run `npm run sync:stark` to regenerate these files after changing core. Append `-- --abi-only` for an ABI-only change.
