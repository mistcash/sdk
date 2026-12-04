import { isAddressEqual } from 'viem';
import { book } from '@/lib/mist/config';
import { approveJoin, type JoinRequestJson } from '@/lib/server/reserve';

export async function POST(request: Request) {
  const body = (await request.json()) as JoinRequestJson;
  // Your admission policy goes here (KYC, invite code, session): signing admits the member.
  if (!isAddressEqual(body.reserve, book.reserve)) {
    return Response.json({ error: 'Not admitted to this reserve.' }, { status: 403 });
  }
  const approval = await approveJoin(body);
  return Response.json({ ...approval, deadline: approval.deadline.toString() });
}
