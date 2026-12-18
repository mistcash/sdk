import { Wallet } from '@mistcash/example-wallet';

export default function Page() {
  return (
    <Wallet
      chamber={process.env.NEXT_PUBLIC_CHAMBER}
      reserve={process.env.NEXT_PUBLIC_RESERVE}
      token={process.env.NEXT_PUBLIC_TOKEN}
    />
  );
}
