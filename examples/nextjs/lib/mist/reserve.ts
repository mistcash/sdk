// The member's side of joining: fetch the reserve's public key, and hand the
// reserve service the key exchange to approve.
import { bytesToHex, hexToBytes, type Hex } from 'viem';
import type { ManagerApproval } from '@mistcash/sdk';
import { reserveServiceUrl } from './config';

export async function reserveHalf() {
  const { publicKey } = (await (await fetch(`${reserveServiceUrl}/manager-key`)).json()) as { publicKey: Hex };
  return {
    managerPublicKey: hexToBytes(publicKey),
    managerSide: async (req: { cipherText: Uint8Array; reserve: Hex; mistAddr: string }): Promise<ManagerApproval> => {
      const res = await fetch(`${reserveServiceUrl}/join`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...req, cipherText: bytesToHex(req.cipherText) }),
      });
      if (!res.ok) throw new Error(`The reserve refused the join: ${await res.text()}`);
      const a = (await res.json()) as Omit<ManagerApproval, 'deadline'> & { deadline: string };
      return { ...a, deadline: BigInt(a.deadline) };
    },
  };
}
