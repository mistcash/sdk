# Node examples

Server-side scripts on `@mistcash/sdk`, run with `tsx`.

```bash
npm install
cp .env.example .env   # fill in the deployment
```

| Script | Who runs it | What it does |
| --- | --- | --- |
| `npm run shield -- 1.5` | a user | Join the reserve, deposit 1.5 tokens into a private note, withdraw them back |
| `npm run payouts -- user-7 0.4 0xRecipient` | a custodian | A treasury identity pays a user's identity privately; the user withdraws to an address |
| `npm run reserve-service` | the reserve | HTTP service that approves joins (`GET /manager-key`, `POST /join`) |
| `npm run screener -- --claim` | the reserve | Become the reserve's deposit screener, then `npm run screener` approves or rejects queued deposits |
| `npm run auditor` | the reserve | Decrypt members' spends from the Chamber's `PrivateTransfer` events |

`shield` and `payouts` join through the reserve service when
`RESERVE_SERVICE_URL` is set. Without it they sign the join themselves with
`PRIVATE_KEY`, which works when that key holds the reserve's USERS
permission, as the reserve admin of a local deployment does.

With a screener in place, a deposit waits in a queue:

```bash
npm run screener -- --claim       # this account now screens the reserve
npm run shield -- 1               # deposit is queued
npm run screener -- --once        # approve (or reject, for BLOCKED_DEPOSITORS)
npm run shield -- withdraw 1      # spend the approved note
npm run shield -- reclaim         # or take back a rejected or undecided deposit
npm run screener -- --release     # stop screening
```

## Files

- `lib/chain.ts`: the viem `ChainAdapter`
- `lib/config.ts`: the deployment and signer from `.env`
- `lib/identity.ts`: a MIST secret from a wallet signature
- `lib/custody.ts`: many MIST identities from one server seed
- `lib/reserve.ts`: the reserve's half of a join, in-process or over HTTP
- `lib/members.ts`: the reserve service's record of members' key exchanges
- `lib/wallet-file.ts`: saves notes, key exchanges and key indices to `.data/`

`.data/` holds what spends need and what reads members' spends: back it up
and keep it private.
