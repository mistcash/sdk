import type { ReactNode } from 'react';

export const metadata = { title: 'MIST · Next.js' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
