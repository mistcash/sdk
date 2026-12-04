'use client';

import { useState } from 'react';
import { formatUnits, isAddress, parseUnits, type Hex } from 'viem';
import { useMist } from '@/lib/mist/MistProvider';

export default function Page() {
  const mist = useMist();
  const fmt = (v: bigint) => formatUnits(v, mist.decimals);
  const busy = mist.progress !== null;

  return (
    <main style={{ maxWidth: 520, margin: '48px auto', fontFamily: 'system-ui, sans-serif', lineHeight: 1.5 }}>
      <h1>MIST private payments</h1>

      {!mist.address ? (
        <button onClick={mist.connect} disabled={busy}>Connect wallet</button>
      ) : (
        <>
          <p>
            <code>{mist.address}</code>
            <br />
            Public: {fmt(mist.publicBalance)} · Private: {fmt(mist.balance)}
            {mist.pending.length > 0 && ` · ${mist.pending.length} deposit(s) awaiting screening`}
          </p>

          {!mist.isMember ? (
            <section>
              <p>This reserve only lets members spend. Joining registers your MIST identity with it.</p>
              <button onClick={mist.join} disabled={busy}>Join reserve</button>
            </section>
          ) : (
            <>
              <AmountForm label="Deposit" decimals={mist.decimals} disabled={busy} onSubmit={(amount) => mist.deposit(amount)} />
              <AmountForm label="Withdraw" decimals={mist.decimals} disabled={busy} withRecipient onSubmit={(amount, to) => mist.withdraw(amount, to)} />
            </>
          )}
        </>
      )}

      {mist.progress && <p>⏳ {mist.progress}…</p>}
      {mist.error && <p style={{ color: 'crimson' }}>{mist.error}</p>}
    </main>
  );
}

function AmountForm(props: {
  label: string;
  decimals: number;
  disabled: boolean;
  withRecipient?: boolean;
  onSubmit: (amount: bigint, to?: Hex) => void;
}) {
  const [amount, setAmount] = useState('');
  const [to, setTo] = useState('');
  return (
    <form
      style={{ display: 'flex', gap: 8, margin: '12px 0' }}
      onSubmit={(e) => {
        e.preventDefault();
        props.onSubmit(parseUnits(amount, props.decimals), isAddress(to) ? to : undefined);
      }}
    >
      <input placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required />
      {props.withRecipient && <input placeholder="To (default: you)" value={to} onChange={(e) => setTo(e.target.value)} />}
      <button disabled={props.disabled}>{props.label}</button>
    </form>
  );
}
