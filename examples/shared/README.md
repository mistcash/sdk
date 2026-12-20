# Browser wallet on Anvil

1. Run `npm ci && npm run build` at the SDK root. In a matching core checkout,
   run `e2e/run.sh --until deploy --keep`. Locate the run directory it prints.
2. In a disposable wallet profile, add the local RPC URL from `state/rpc`
   with chain ID 31337. Use the disposable account in `keys/alice`, funded
   with gas and mock USDC. Keep the run directory and keys private.
3. In [Next.js](../nextjs) or [Vite](../vite-react), copy the example
   environment file. Fill the three addresses from `book.json` in order,
   using `chamber`, `defaultReserve` and `usdc`. Run `npm install` then
   `npm run dev` and open the localhost URL.
4. Connect, enter 10 USDC, approve the Reserve and confirm the deposit.
   Enter 1 USDC and prove a withdrawal. The wallet submits the proof to
   the Chamber and keeps the change. Expand the timings to inspect local
   proving. A public exit reveals the remaining note opening on-chain.

[Wallet.tsx](Wallet.tsx) manages one wallet-owned note at a time. Both
the deposit and withdrawal incur the reserve fee. This example stores
openings in plain text in local storage. Use one tab and disposable assets.
Clearing browser data or changing origins loses access to the note.

The wallet checks that `Reserve.registrationRequired()` is false before
creating blinded notes without a registered key. The [Node example](../node)
shows the admin registering a member with `Reserve.addUser`.

Each app installs a copy of this component and the SDK. After an SDK
change, run `npm run build` at the SDK root. Then run `npm ci` in the app
using the lockfile created by the first install. This refreshes the worker,
WASM and digest together. Stop the Anvil process in `state/anvil_pid`
when finished.
