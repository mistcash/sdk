# Examples

Runnable apps for `@mistcash/sdk`. Each one installs the SDK from this
repository's root, so it matches the code next to it: run
`npm install && npm run build` at the root first. To start your own project
from one, copy its folder, delete its `.npmrc`, and set `@mistcash/sdk` in its
`package.json` to a published version.

| Example | Shows |
| --- | --- |
| [`node/`](./node) | Server-side scripts: shield and unshield, custodial payouts, the reserve's join service, a deposit screener, an auditor |
| [`vite-react/`](./vite-react) | A browser wallet app: connect, join, deposit, withdraw, with proving in a Web Worker |
| [`nextjs/`](./nextjs) | The same app on Next.js, with the reserve's join service as Route Handlers |

## How the pieces fit

- **`MistClient`** is the stateful entry point. You give it a `ChainAdapter`
  (reads, writes, logs; each example builds one on viem), a prover, and two
  resolvers: `secretOf` for a MIST identity's secret and `addressOf` for a
  public account's address.
- **Identities.** `me` is a public account; `me (MIST)` is its private
  identity. The examples derive the MIST secret from a wallet signature over a
  fixed message, so the same account gets the same identity in a script and
  in a browser wallet.
- **Joining.** A reserve with members only lets members spend. `client.join`
  runs an X-Wing key exchange with the reserve and registers the member. The
  reserve's half (`managerSide`) runs in a service the reserve operates:
  `node/reserve-service.ts`, or `nextjs/app/api/join`.
- **Local state.** Notes, key exchanges and used key indices live only with
  the client. Each example saves them (a JSON file in Node, `localStorage` in
  the browser) after every action. Without them, the funds cannot be spent.
- **Proving** takes a few seconds. In browsers the examples run it in a Web
  Worker with `createWorkerProver`, so the page stays responsive.

## Run against a local chain

The examples default to a local [anvil](https://book.getfoundry.sh/anvil/)
chain with the dev fixtures from `mistcash/core` (`Deploy.s.sol`: a token,
and one reserve whose admin is anvil dev account 0).

1. Start anvil, then deploy from a `mistcash/core` checkout. The fixtures
   register one user; `USER_KEY_EXCHANGE` is that user's key exchange.

   ```bash
   anvil
   cd core/contracts
   PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
   DEV_FIXTURES=true USER_KEY_EXCHANGE=0x6b6579 \
     forge script script/Deploy.s.sol --broadcast --rpc-url http://127.0.0.1:8545
   cat deployments/31337.json   # the address book
   ```

2. Copy each example's `.env.example` to `.env` (`.env.local` for Next.js)
   and fill in the deployment's addresses.
3. Run the reserve service: `cd node && npm install && npm run reserve-service`.
   The Vite app joins through it.
4. Import an anvil dev account into your browser wallet and add the local
   network (chain id `31337`). The fixture token sits with dev account 0:
   send some to the account you use.
