'use client';

// One MistClient per connected account, shared through React context.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { erc20Abi, type Hex } from 'viem';
import { MistClient, rand, type Note } from '@mistcash/sdk';
import { browserChain, injectedWallet, publicClient } from './chain';
import { book, chain } from './config';
import { mistSecret } from './identity';
import { getProver } from './prover';
import { reserveHalf } from './reserve';
import { loadWallet, localStore, saveWallet } from './storage';

/** `me` is the connected account; `me (MIST)` its private identity. */
export const ME = 'me (MIST)';

interface Session {
  address: Hex;
  client: MistClient;
  save: () => Promise<void>;
}

interface MistState {
  address?: Hex;
  isMember: boolean;
  /** Spendable private balance at the reserve, in base units. */
  balance: bigint;
  /** Deposits waiting on the reserve's screener. */
  pending: Note[];
  /** Public token balance of the connected account. */
  publicBalance: bigint;
  decimals: number;
  /** The step in progress (`Approving`, `Proving in your browser`, ...), or null. */
  progress: string | null;
  error: string | null;
  connect: () => Promise<void>;
  join: () => Promise<void>;
  deposit: (amount: bigint) => Promise<void>;
  withdraw: (amount: bigint, to?: Hex) => Promise<void>;
}

const MistContext = createContext<MistState | null>(null);

export function MistProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>();
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState({ isMember: false, balance: 0n, pending: [] as Note[], publicBalance: 0n, decimals: 18 });

  // Start loading the ~20 MB prover as soon as the app mounts.
  useEffect(() => void getProver(), []);

  const refresh = useCallback(async (s: Session | undefined = session) => {
    if (!s) return;
    const [isMember, publicBalance, decimals] = await Promise.all([
      s.client.isMember(book.reserve, ME),
      publicClient.readContract({ address: book.token, abi: erc20Abi, functionName: 'balanceOf', args: [s.address] }),
      publicClient.readContract({ address: book.token, abi: erc20Abi, functionName: 'decimals' }),
    ]);
    setView({
      isMember,
      balance: s.client.total(s.client.unspent(book.reserve, ME)),
      pending: s.client.notes.filter((n) => n.screening === 'pending'),
      publicBalance,
      decimals,
    });
  }, [session]);

  // Every action: show its stages, save the wallet after, surface errors.
  const run = useCallback(
    async (label: string, action: (s: Session) => Promise<unknown>) => {
      if (!session) return setError('Connect a wallet first.');
      setError(null);
      setProgress(label);
      try {
        await action(session);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        await session.save();
        await refresh();
        setProgress(null);
      }
    },
    [session, refresh],
  );

  const connect = useCallback(async () => {
    setError(null);
    try {
      const wallet = injectedWallet();
      const [address] = await wallet.requestAddresses();
      await wallet.switchChain({ id: chain.id }).catch(() => wallet.addChain({ chain }));
      setProgress('Sign to unlock your MIST identity');
      const secret = await mistSecret(({ message }) => wallet.signMessage({ account: address, message }));
      const store = localStore(`mist:${chain.id}:${address}`);
      const client = new MistClient({
        book,
        chainId: chain.id,
        chain: browserChain(wallet, address),
        prover: getProver(),
        store,
        secretOf: () => secret,
        addressOf: (name) => (name.startsWith('0x') ? (name as Hex) : address),
        callbacks: { onProgress: setProgress },
      });
      await loadWallet(client, store);
      // Deposits a screener approved since the last visit become spendable.
      await client.refreshScreening();
      const s = { address, client, save: () => saveWallet(client, store) };
      await s.save();
      setSession(s);
      await refresh(s);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
    }
  }, [refresh]);

  const value = useMemo<MistState>(
    () => ({
      ...view,
      address: session?.address,
      progress,
      error,
      connect,
      join: () => run('Joining', async ({ client }) => client.join({ id: ME, reserve: book.reserve, ...(await reserveHalf()) })),
      deposit: (amount) => run('Depositing', ({ client }) => client.deposit({ reserve: book.reserve, id: ME, amount, blinding: rand() })),
      withdraw: (amount, to) =>
        run('Withdrawing', ({ client }) => client.spend({ id: ME, reserve: book.reserve, amount: 0n, withdraw: amount, withdrawTo: to ?? 'me' })),
    }),
    [view, session, progress, error, connect, run],
  );

  return <MistContext.Provider value={value}>{children}</MistContext.Provider>;
}

export function useMist(): MistState {
  const state = useContext(MistContext);
  if (!state) throw new Error('useMist must be used inside <MistProvider>');
  return state;
}
