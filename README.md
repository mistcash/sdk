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

## Deployment compatibility

The proof-exit circuit changes the verifier configuration ID. The earlier Sepolia deployment cannot verify these proofs. `DEPLOYMENTS` includes only address books that match the packaged P100 config ID. Verify the full profile and runtime before using any deployment. A matching profile name alone is insufficient.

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

## Follow a note

1. Create a note with `prover.note`. Approve the reserve to pull the asset, then deposit through `starkChamberAbi`. Confirm the amount after fees and wait for `NoteAppended`. For a managed reserve, the admin calls `addUser` using `starkReserveAbi`.
2. Call `readStarkState` with logs starting at deployment. It checks the verifier's config ID and full profile, the Chamber ID and all three roots at one block. Combine its request fields with your inputs and outputs. Check `prover.preview` before proving. For secret-authorised spends, leave the public owner field at zero.
3. Call `prover.prove` and send the returned `data` to the Chamber proxy. The prover verifies the proof locally. Check the receipt and resulting notes before recording settlement.
4. For a full withdrawal, set both output amounts to zero and specify the recipient. Keep the current `users_leaves` and omit `ukx` and `key_index`. A proof exit spends the inputs without appending notes. `isProofExit(preview)` checks the two zero output hashes, positive amount and empty auditor data. `encodeStarkSpend` routes that proof to `proofExit`. The public event reports `registrationProven = false` because the exit omits registration evidence. It makes no claim about the owner's registration history.
5. A wallet or contract can also use `encodePublicExit(note, caller)` to reveal one whole note and pay itself. A secret owner needs the proof route.

Use `quoteStarkWithdrawal` with `{ kind: 'proofExit', inputs: preview }` for a proof exit, `{ kind: 'handleZkp', inputs: preview }` for an ordinary withdrawal or `{ kind: 'publicExit', note, caller }` for an opening. Both exits remain subject to fees and the spend pause. The gross withdrawal cap applies to ordinary spends. Check the payout and recipient before sending.

## Local performance and verification

With WebGPU off, browsers supporting JSPI and at least four logical CPUs can use two to six child workers for the larger nonce searches. Allow the same trusted worker URL in your policy. Helpers use separate memory and receive only the verified module and search parameters. A timeout or invalid result falls back to serial Rust. Node runs serially. The memory counter covers only the prover.

`prover.setup.ms` includes startup and `setup.keyMs` covers key setup in the packaged prover. A proof returns `timing.ms` including local verification, `timing.rounds`, `timing.memoryBytes` and GPU dispatch, transfer and wait counters in `timing.gpu`. The worker populates `timing.phases` for witness construction, proving, encoding, verification and serialisation. Nested phases overlap. Keep timings out of shared logs.

Run `npm run verify` to typecheck, build and test the package. With the matching core checkout, run `npm run stark:check -- --rebuild` and `npm run stark:proofs` to compare the contract ABIs, profiles, vectors and WASM, then verify the `P100` corpus and reject its tampered proofs and forged statements. Rebuilds require Foundry, Rust nightly-2026-01-15 with the wasm32-unknown-unknown target and Binaryen 132. Set `MIST_CORE` for a different source path. Run `npm run sync:stark` to regenerate these files after changing core. Append `-- --abi-only` for an ABI-only change.
