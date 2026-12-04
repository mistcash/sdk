// The reserve service's record of each member's key exchange. The key
// exchange opens that member's spends, so keep this file as secret as the
// reserve's own key.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Member {
  reserve: string;
  mistAddr: string;
  ukx: string;
  joinedAt: string;
}

const FILE = process.env.MEMBERS_FILE ?? '.data/members.json';

export const members = (): Member[] => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : []);

export function addMember(m: Member) {
  mkdirSync(dirname(FILE), { recursive: true });
  const others = members().filter((x) => !(x.reserve === m.reserve && x.mistAddr === m.mistAddr));
  writeFileSync(FILE, JSON.stringify([...others, m], null, 2));
}
