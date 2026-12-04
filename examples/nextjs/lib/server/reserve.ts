// The reserve's half of `client.join`, run on the server: unlock the
// member's key exchange and sign the membership leaf as a USERS holder.
import 'server-only';
import { createPublicClient, hexToBytes, http, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CORE_ABI, decapsulate, deriveUkx, managerKeys, type ManagerApproval } from '@mistcash/sdk';
import { loadProver } from '@mistcash/sdk/prover';
import { book, chain } from '@/lib/mist/config';

const abi = parseAbi(CORE_ABI);
const signer = privateKeyToAccount(process.env.RESERVE_PRIVATE_KEY as Hex);
const keys = managerKeys(process.env.RESERVE_PRIVATE_KEY as Hex);
const publicClient = createPublicClient({ chain, transport: http() });

export const managerPublicKey = keys.publicKey;

export interface JoinRequestJson {
  cipherText: Hex;
  reserve: Hex;
  mistAddr: string;
}

export async function approveJoin(req: JoinRequestJson): Promise<ManagerApproval> {
  const prover = await loadProver(); // Node: reads mist.wasm from node_modules, once per process
  const ukx = deriveUkx(decapsulate(hexToBytes(req.cipherText), keys.secretKey), req.reserve, req.mistAddr);
  // Keep `ukx` (for example in your database) to read this member's spends
  // later with client.openPayload. Only the leaf goes on-chain.
  const leaf = BigInt(await prover.hash2(req.mistAddr, ukx));
  const deadline = (await publicClient.getBlock()).timestamp + 3600n;
  const digest = await publicClient.readContract({
    address: book.registrar,
    abi,
    functionName: 'registerUserDigest',
    args: [req.reserve, leaf, signer.address, deadline],
  });
  return { ukx, signer: signer.address, deadline, signature: await signer.sign({ hash: digest }) };
}
