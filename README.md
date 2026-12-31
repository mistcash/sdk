# @mistcash/sdk

Prove and verify MIST payments with STwo under the `P100` profile. Import the generated contract ABIs from `@mistcash/sdk/abi` and use them with viem for deposits, reserve administration and settlement. Use test assets only.

**Documentation:** [docs.mist.cash](https://docs.mist.cash/). Start with [Install](https://docs.mist.cash/sdk/install/) and the [Quick start](https://docs.mist.cash/sdk/quick-start/).

```sh
npm install @mistcash/sdk viem
```

## Run a payment locally

The package includes a local devnet for development and tests: the Chamber, its verifier, two reserves, mock assets and funded accounts on your own machine. It needs [Foundry](https://getfoundry.sh) v1.8.1 for Anvil, and Node 22.12 or later.

```sh
npx -p @mistcash/sdk mist-devnet
```

It starts Anvil on a free port, or on the one you name, and replays the signed deployment in `devnet/devnet.json`. It prints a run directory with the RPC URL, the address book and test keys, and runs until Ctrl-C. Every start gives the same contracts at the same addresses with no other state. The keys are Anvil's public development keys, so never use them on another chain. The [local devnet](https://docs.mist.cash/sdk/local-devnet/) page lists the accounts.

The [Node walkthrough](examples/node/README.md) registers a member, screens a deposit, proves a transfer and withdraws on it. The [Vite React](examples/vite-react/README.md) and [Next.js](examples/nextjs/README.md) examples demonstrate the browser worker with a connected wallet.

## Sepolia

The `P100` stack is live on Sepolia with test assets. `DEPLOYMENTS[11155111]` holds its full book: the reserves, tokens, verifier modules, profile and deployment blocks.

| Contract | Address |
| --- | --- |
| `MistSpendVerifier` (`P100`) | `0xf1cE1BF9C054D03069eF48359C1C73208e8132cC` |
| Chamber proxy | `0xc0Ee45EEA702E998CFD210c9c1589183182A5193` |
| `defaultReserve` (registration off) | `0x20A975848e07464627F8aD0D8cAEacEb2e65b5EB` |
| `reserve` (registration required) | `0xAD39cC2F585CDbF63FEF6FAF776D7F4f7f7dcCe2` |

Read the trees from the book's `deployBlock` (12385447). `npm run deployments` regenerates the books from a core checkout and `npm run deployments:check` compares them.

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

1. Create a note with `prover.note`. Approve the reserve to pull the asset, then deposit through `starkChamberAbi`. Confirm the amount after fees and wait for `NoteAppended`.
2. Call `readStarkState` with logs starting at deployment. It checks the verifier's config ID and full profile, the Chamber ID, all three roots and each reserve's registration mode at one block. Combine its request fields with your inputs and outputs. Check `prover.preview` before proving. For secret-authorised spends, leave the public owner field at zero.
3. Call `prover.prove` and send the returned `data` to the Chamber proxy. The prover verifies the proof locally. Check the receipt and resulting notes before recording settlement.
4. Every withdrawal is a `handleZkp` proof spend with `withdraw_to` and a positive amount. The asset cap and the fee apply to it.

Call `quoteStarkWithdrawal(client, chamber, { kind: 'handleZkp', inputs: preview })` to check the pause, cap and fee at one block. Check `quote.net` before sending. The fee can change before settlement. A quote neither verifies the note nor guarantees a payout.

## Registration and messaging

A reserve either requires registration or does not. `Reserve.registrationRequired()` reports the mode, and the admin changes it with `setRegistrationRequired`. `addUser` reverts while registration is off. The reserve's zkState leaf commits to an effective users root: 0 while registration is off, 1 while it is on with no users, otherwise the users root. `readStarkState` returns `registration_required` for the requested reserve and `reserves` for every reserve in the zkState tree, and rejects a tree whose effective root disagrees with the chain.

- Private spend, registration off: pass a fresh random 32-byte `ukx` for every spend, with `key_index: 0`. The public data then has the same form as a registered spend's.
- Private spend, registration on: `ukx` is registered with `addUser` as `prover.userLeaf(owner, ukx)`. Each `key_index` of one `ukx` is used once.
- Both take a nonzero `ukx` together with `key_index`. The auditor data is the 32-byte `txKey` followed by a 184-byte ciphertext, 216 bytes in all.
- Public spend, at any reserve: set `public_spend: true` and omit `ukx` and `key_index`. Both inputs belong to one owner, who is published with the notes and amounts in `PublicTransfer`. `public_spend` and `ukx` are mutually exclusive.

`prover.audit` returns each decrypted message with `in1_note`, `in2_note`, the output owner commitments, amounts and asset.

## Relayed spends

A relayer can submit a spend to a `RelayRouter` and take its fee from the withdrawal, so the spender needs no wallet with gas. The spend withdraws to the router and is authorised by the owner secret (`auth_done: true`). Its `tx_payload` commits to the relay terms: relayer, relayer fee, recipient and a 32-byte memo for the sender. The terms are public, so encrypt anything private in the memo.

1. Read `feeBps()` and `FEE_DENOMINATOR()` from the reserve. `withRelayFee(request, { chainId, router, relayer, fee, change, reserveFee, memo })` returns `{ request, terms }`. It takes `fee` out of the `change` output and adds it to the withdrawal. A private transfer withdraws only the fee, and `terms.recipient` is zero. A withdrawal sends the router its amount plus `fee`, and `terms.recipient` is the request's `withdraw_to`. The reserve cap applies to that sum, so quote the preview of the returned request. The recipient gets `quote.net` minus `terms.relayerFee`. `terms.relayerFee` is `fee` minus the reserve fee.
2. The change note holds less than before. Rebuild it with `prover.note`, the same `blinding` and the new amount from `request.outputs`.
3. Prove the returned request with `prover.prove`.
4. Store the change note and `terms`, then submit. `encodeRelay(proof, { chainId, router, terms })` returns `{ to, data }` for `RelayRouter.relay`. It rejects terms the proof does not commit to.

If the reserve fee changes before the relay lands, a private transfer reverts and needs a new proof. A withdrawal still pays the relayer in full while enough arrives, and the recipient bears the difference.

A proof stays valid until its inputs are spent, even after a relayer reports an error. Anyone who sees it can also send it straight to the Chamber. The router then holds the withdrawal under the spend's `nullifier1` until someone calls `settle(nullifier1, terms)`, which pays the same relayer and recipient. Keep the change note and `terms` of every attempt until the inputs are spent and the router has paid out. `starkRelayRouterAbi` in `@mistcash/sdk/abi` holds the router's functions, event and errors.

## Local performance and verification

With WebGPU off, browsers supporting JSPI and at least four logical CPUs can use two to six child workers for the larger nonce searches. Allow the same trusted worker URL in your policy. Helpers use separate memory and receive only the verified module and search parameters. A timeout or invalid result falls back to serial Rust. Node runs serially. The memory counter covers only the prover.

`prover.setup.ms` includes startup and `setup.keyMs` covers key setup in the packaged prover. A proof returns `timing.ms` including local verification, `timing.rounds`, `timing.memoryBytes` and GPU dispatch, transfer and wait counters in `timing.gpu`. The worker populates `timing.phases` for witness construction, proving, encoding, verification and serialisation. Nested phases overlap. Keep timings out of shared logs.

Run `npm run verify` to typecheck, build and test the package. With the matching core checkout, run `npm run stark:check -- --rebuild` and `npm run stark:proofs` to compare the contract ABIs, profiles, vectors and WASM, then verify the `P100` corpus and reject its tampered proofs and forged statements. Rebuilds require Foundry, Rust nightly-2026-01-15 with the wasm32-unknown-unknown target and Binaryen 132. Set `MIST_CORE` for a different source path. `wasm/stark.json` records the core commit the WASM was built from as `builtFrom`, and the rebuild check asserts it matches. Run `npm run sync:stark` to regenerate these files after changing core, and core's `e2e/devnet.sh --out` to rewrite `devnet/devnet.json`. The package refuses to build when the two name different core commits. Append `-- --abi-only` for an ABI-only change.

`test/stark-vectors.json`, `test/hash-vectors.json` and `test/note-vectors.json` hold seeded values for public inputs, tagged BLAKE2b hashes, and notes with their messages. Use them to check another implementation. [Notes and hashes](https://docs.mist.cash/circuits/notes-and-hashes/) says what goes into each hash.

Run `npm run stark:relay -- <run directory>` with a matching core checkout, against a local devnet. It deploys a `RelayRouter`, compares `relayPayload` with the contract and relays a private transfer and withdrawals with real proofs.
