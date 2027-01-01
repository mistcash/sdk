# A local STwo payment

Run a screened deposit, private transfer and withdrawal on Anvil. The example uses disposable test keys and mock assets. It keeps note openings in memory and discards them on exit.

Requires Node 22.12 or later and [Foundry](https://getfoundry.sh) v1.8.1.

1. Build the SDK from its root with `npm ci && npm run build`.
2. In `examples/node`, start the local devnet. It prints a run directory and runs until Ctrl-C.

   ```sh
   npm install
   npm run chain
   ```

3. In a second terminal, run the payment with that directory. After a local SDK rebuild, use `npm ci` in the example to refresh its installed copy.

   ```sh
   npm run typecheck
   npm start -- /path/to/mist-devnet-XXXXXX
   ```

`npm run chain` is the package's `mist-devnet` command. The deployer administers both reserves and owns the Chamber. It and Alice hold the mock assets.

[The script](./payment.ts) reads the local RPC, address book and actor keys from the run directory. The reserve admin registers two members directly. A screener approves Alice's deposit of 100 base units. The two members each authorise a spend with a secret, and a relayer submits both proofs. Bob receives 100 units. The script checks receipts, nullifiers, balances and both encrypted audit messages.

In an application, keep the members' secrets separate, exchange each member's `ukx` privately with the auditor and persist notes and used key indices. Here one process plays all the parts.
