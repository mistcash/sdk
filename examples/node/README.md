# A local STwo payment

Run a screened deposit, private transfer and withdrawal on Anvil. The example uses disposable test keys and mock assets. It keeps note openings in memory and discards them on exit.

1. In the matching core checkout, run `e2e/run.sh --until deploy --keep`. Copy the run directory printed by the script.
2. Build the SDK from its root with `npm ci && npm run build`.
3. In `examples/node`, run the following commands with that directory. After a local SDK rebuild, use `npm ci` in the example to refresh its installed copy.

```sh
npm install
npm run typecheck
npm start -- /absolute/path/to/core/e2e/out/anvil-YYYYMMDDTHHMMSSZ-XXXXXX
```

[The script](./payment.ts) reads the local RPC, address book and actor keys from that directory. The reserve admin registers two members directly. A screener approves Alice's deposit of 100 base units. The two members each authorise a spend with a secret, and a relayer submits both proofs. Bob receives 100 units. The script checks receipts, nullifiers, balances and both encrypted audit messages.

In an application, keep the members' secrets separate, exchange each member's `ukx` privately with the auditor and persist notes and used key indices. Here one process plays all the parts. Stop the disposable Anvil instance when done. Its PID is in `state/anvil_pid`.
