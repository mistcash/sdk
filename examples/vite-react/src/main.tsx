import { createRoot } from 'react-dom/client';
import { Wallet } from '@mistcash/example-wallet';

createRoot(document.getElementById('root')!).render(
  <Wallet
    chamber={import.meta.env.VITE_CHAMBER}
    reserve={import.meta.env.VITE_RESERVE}
    token={import.meta.env.VITE_TOKEN}
  />,
);
