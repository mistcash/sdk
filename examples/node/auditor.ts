// The reserve reads its members' spends. Every spend at a reserve with
// members publishes its outputs encrypted to the spender's key exchange,
// which the reserve service recorded at join (lib/members.ts).
//
//   npm run auditor
import { erc20Abi, formatUnits, parseAbiItem, type Hex } from 'viem';
import { MistClient } from '@mistcash/sdk';
import { loadProver } from '@mistcash/sdk/prover';
import { book, chainAdapter, chainId, publicClient } from './lib/config.js';
import { members } from './lib/members.js';

const prover = await loadProver(); // decrypt runs in the prover
const client = new MistClient({ book, chainId, chain: chainAdapter, prover });
for (const m of members()) client.ukx[`${m.reserve}:${m.mistAddr}`] = m.ukx;

const decimals = await publicClient.readContract({ address: book.token, abi: erc20Abi, functionName: 'decimals' });

const logs = await publicClient.getLogs({
  address: book.chamber,
  event: parseAbiItem('event PrivateTransfer(uint256 indexed privateTxKey, uint256 newNote1, uint256 newNote2, uint256[] commitments)'),
  fromBlock: BigInt(process.env.START_BLOCK ?? 0),
});

for (const log of logs) {
  const opened = await client.openPayload({ reserve: book.reserve, commitments: log.args.commitments!.map(String) });
  if (!opened) continue; // sent by someone who is not this reserve's member
  // [token, then each output's owner commitment H2(blinding, owner) and amount].
  // A withdrawal's public amount is in the transaction itself, not here.
  const [token, owner1, amount1, owner2, amount2] = opened.plaintext;
  console.log({
    tx: log.transactionHash,
    spender: opened.owner,
    token: `0x${BigInt(token).toString(16).padStart(40, '0')}` as Hex,
    outputs: [
      { ownerCommitment: owner1, amount: formatUnits(BigInt(amount1), decimals) },
      { ownerCommitment: owner2, amount: formatUnits(BigInt(amount2), decimals) },
    ],
  });
}
