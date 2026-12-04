import type { ReactNode } from 'react';
import { MistProvider } from '@/lib/mist/MistProvider';

export const metadata = { title: 'MIST · Next.js' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <MistProvider>{children}</MistProvider>
      </body>
    </html>
  );
}
