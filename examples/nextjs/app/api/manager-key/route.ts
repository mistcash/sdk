import { bytesToHex } from 'viem';
import { managerPublicKey } from '@/lib/server/reserve';

export function GET() {
  return Response.json({ publicKey: bytesToHex(managerPublicKey) });
}
