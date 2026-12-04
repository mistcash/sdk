// The reserve's join service: members' apps call it from `client.join`'s
// `managerSide`. It unlocks each member's key exchange, signs the membership
// leaf as a USERS holder, and keeps the key exchange so auditor.ts can read
// that member's spends.
//
//   npm run reserve-service
//
//   GET  /manager-key -> { publicKey }                     the reserve's X-Wing public key
//   POST /join        { cipherText, reserve, mistAddr } -> { ukx, signer, deadline, signature }
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { bytesToHex, isAddressEqual } from 'viem';
import { loadProver } from '@mistcash/sdk/prover';
import { account, book, privateKey } from './lib/config.js';
import { addMember } from './lib/members.js';
import { approveJoin, reserveKeys, toApprovalJson, toJoinRequest, type JoinRequestJson } from './lib/reserve.js';

const PORT = Number(process.env.PORT ?? 8787);

const prover = await loadProver();
const keys = reserveKeys(privateKey);

/**
 * Your admission policy: KYC, an invite code, a session cookie. Signing
 * admits the member, so check who is asking before you do.
 */
async function mayJoin(_req: IncomingMessage, body: JoinRequestJson): Promise<boolean> {
  return isAddressEqual(body.reserve, book.reserve);
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.method === 'GET' && req.url === '/manager-key') {
    return send(res, 200, { publicKey: bytesToHex(keys.publicKey) });
  }
  if (req.method === 'POST' && req.url === '/join') {
    const body = JSON.parse(await readBody(req)) as JoinRequestJson;
    if (!(await mayJoin(req, body))) return send(res, 403, { error: 'Not admitted to this reserve.' });
    const approval = await approveJoin(toJoinRequest(body), { managerSecretKey: keys.secretKey, signer: account, prover });
    addMember({ reserve: body.reserve, mistAddr: body.mistAddr, ukx: approval.ukx, joinedAt: new Date().toISOString() });
    return send(res, 200, toApprovalJson(approval));
  }
  send(res, 404, { error: 'Not found' });
}

createServer((req, res) => {
  // Browser apps on another origin call this service.
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  handle(req, res).catch((e) => send(res, 500, { error: String((e as Error).message ?? e) }));
}).listen(PORT, () => console.log(`Reserve service for ${book.reserve} on http://localhost:${PORT}`));

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
