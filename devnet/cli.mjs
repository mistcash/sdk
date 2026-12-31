#!/usr/bin/env node
// A local MIST chain: start Anvil, replay the signed deployment in devnet.json and write a run
// directory with the RPC URL, the address book and test keys. Runs until Ctrl-C.
// Usage: mist-devnet [port]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestClient, http, parseAbi, publicActions, toHex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';

// Anvil's public development accounts. Anyone can sign for them: use them on this chain only.
const mnemonic = 'test test test test test test test test test test test junk';
const actors = ['deployer', 'alice', 'bob', 'relayer', 'screener', 'guardian'];

const requested = process.argv[2] ?? '0';
if (process.argv.length > 3 || !/^\d{1,5}$/.test(requested) || Number(requested) > 65535) {
  console.error('Usage: mist-devnet [port]');
  process.exit(1);
}
const { chain, book, configId, transactions } = JSON.parse(readFileSync(new URL('./devnet.json', import.meta.url), 'utf8'));
const run = mkdtempSync(join(tmpdir(), 'mist-devnet-'));

const node = spawn('anvil', [
  '--host', '127.0.0.1', '--port', requested, '--chain-id', String(chain.chainId), '--mnemonic', mnemonic,
  '--hardfork', chain.hardfork, '--gas-limit', String(chain.gasLimit), '--enable-tx-gas-limit',
  '--timestamp', String(chain.timestamp),
], { stdio: ['ignore', 'pipe', 'inherit'] });
let stopping = false;
const stop = (code) => {
  if (stopping) return;
  stopping = true;
  node.kill();
  rmSync(run, { recursive: true, force: true });
  process.exit(code);
};
node.on('error', () => {
  console.error('Could not start anvil. Install Foundry v1.8.1: https://getfoundry.sh');
  stop(1);
});
node.on('exit', () => stop(1));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(0));

// Another node may hold the requested port, so send nothing until this Anvil says it listens.
const listening = new Promise((done, fail) => {
  setTimeout(() => fail(Error('Anvil did not start within 30 seconds')), 30_000).unref();
  let output = '';
  node.stdout.on('data', (chunk) => {
    if (output === undefined) return;
    output += chunk;
    const port = output.match(/^Listening on 127\.0\.0\.1:(\d+)\n/m)?.[1];
    if (!port) return;
    output = undefined;
    done(port);
  });
});

try {
  const rpc = 'http://127.0.0.1:' + (await listening);
  const client = createTestClient({ chain: foundry, mode: 'anvil', transport: http(rpc), cacheTime: 0 })
    .extend(publicActions);
  // One block a second from the file's start time gives the blocks of the recorded deployment.
  await client.setBlockTimestampInterval({ interval: 1 });
  for (const [i, serializedTransaction] of transactions.entries()) {
    const hash = await client.sendRawTransaction({ serializedTransaction });
    const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 50 });
    if (receipt.status !== 'success' || receipt.blockNumber !== BigInt(i + 1))
      throw Error('Deployment transaction ' + (i + 1) + ' failed');
  }
  const deployed = await client.readContract({
    address: book.verifier, abi: parseAbi(['function configId() view returns (bytes32)']), functionName: 'configId',
  });
  if (deployed !== configId) throw Error('The deployed verifier has another config ID');
  await client.removeBlockTimestampInterval();
  await client.setNextBlockTimestamp({ timestamp: BigInt(Math.floor(Date.now() / 1000)) });
  await client.mine({ blocks: 1 });

  mkdirSync(join(run, 'keys'));
  mkdirSync(join(run, 'state'));
  writeFileSync(join(run, 'book.json'), JSON.stringify(book, null, 2) + '\n');
  writeFileSync(join(run, 'state/rpc'), rpc + '\n');
  for (const [addressIndex, name] of actors.entries()) {
    const { privateKey } = mnemonicToAccount(mnemonic, { addressIndex }).getHdKey();
    writeFileSync(join(run, 'keys', name), toHex(privateKey) + '\n', { mode: 0o600 });
  }
  console.log('Local chain at ' + rpc + '. Run directory:\n' + run);
} catch (error) {
  if (!stopping) console.error(error.shortMessage ?? error.message);
  stop(1);
}
