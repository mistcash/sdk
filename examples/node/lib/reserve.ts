// The reserve's half of `client.join`: unlock the member's key exchange, then
// have a holder of the reserve's USERS permission sign the membership leaf.
// It runs in the reserve's own service (reserve-service.ts); shield.ts calls
// it in-process because on a local deployment one key plays both sides.
import { bytesToHex, hexToBytes, type Hex } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { decapsulate, deriveUkx, managerKeys, type ManagerApproval } from '@mistcash/sdk';
import type { FullProverAdapter } from '@mistcash/sdk/prover';
import { abi } from './chain.js';
import { account, book, privateKey, publicClient } from './config.js';

/** What a member sends: the X-Wing ciphertext and the identity it joins as. */
export interface JoinRequest {
  cipherText: Uint8Array;
  reserve: Hex;
  mistAddr: string;
}

/**
 * Approve one join. `signer` must hold the reserve's USERS permission
 * (the reserve admin holds it). Returns the approval for the member and the
 * key exchange, which the reserve keeps to read that member's spends.
 */
export async function approveJoin(
  req: JoinRequest,
  opts: { managerSecretKey: Uint8Array; signer: PrivateKeyAccount; prover: FullProverAdapter },
): Promise<ManagerApproval> {
  const ukx = deriveUkx(decapsulate(req.cipherText, opts.managerSecretKey), req.reserve, req.mistAddr);
  // The leaf H2(mistAddr, ukx) goes on-chain; the ukx itself never does.
  const leaf = BigInt(await opts.prover.hash2(req.mistAddr, ukx));
  // The signature is good until `deadline` (chain time) and only while the
  // nonces it binds stay put, so read the digest just before signing.
  const deadline = (await publicClient.getBlock()).timestamp + 3600n;
  const digest = await publicClient.readContract({
    address: book.registrar,
    abi,
    functionName: 'registerUserDigest',
    args: [req.reserve, leaf, opts.signer.address, deadline],
  });
  return { ukx, signer: opts.signer.address, deadline, signature: await opts.signer.sign({ hash: digest }) };
}

/** The reserve's long-term X-Wing keys, reproducible from its account key. */
export const reserveKeys = (privateKey: Hex) => managerKeys(privateKey);

// ── Wire format between a member and the reserve service ─────────────────

export interface JoinRequestJson {
  cipherText: Hex;
  reserve: Hex;
  mistAddr: string;
}

export interface ApprovalJson {
  ukx: string;
  signer: Hex;
  deadline: string;
  signature: Hex;
}

export const toJoinRequest = (j: JoinRequestJson): JoinRequest => ({ ...j, cipherText: hexToBytes(j.cipherText) });
export const toApprovalJson = (a: ManagerApproval): ApprovalJson => ({ ...a, deadline: a.deadline.toString() });

/**
 * A `managerSide` for `client.join` that asks a reserve service over HTTP,
 * and the public key to join with.
 */
export async function remoteReserve(serviceUrl: string) {
  const { publicKey } = (await (await fetch(`${serviceUrl}/manager-key`)).json()) as { publicKey: Hex };
  return {
    managerPublicKey: hexToBytes(publicKey),
    managerSide: async (req: JoinRequest): Promise<ManagerApproval> => {
      const body: JoinRequestJson = { ...req, cipherText: bytesToHex(req.cipherText) };
      const res = await fetch(`${serviceUrl}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`Reserve service refused the join: ${await res.text()}`);
      const a = (await res.json()) as ApprovalJson;
      return { ...a, deadline: BigInt(a.deadline) };
    },
  };
}

/**
 * The reserve half for `client.join`: the reserve service at
 * RESERVE_SERVICE_URL when set, else this process, signing with PRIVATE_KEY
 * (a local deployment's reserve admin).
 */
export async function reserveHalf(prover: FullProverAdapter) {
  if (process.env.RESERVE_SERVICE_URL) return remoteReserve(process.env.RESERVE_SERVICE_URL);
  const keys = reserveKeys(privateKey);
  return {
    managerPublicKey: keys.publicKey,
    managerSide: (req: JoinRequest) => approveJoin(req, { managerSecretKey: keys.secretKey, signer: account, prover }),
  };
}
