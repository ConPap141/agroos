import type { Metadata, Viewport } from 'next';
import { Providers } from '@/components/Providers';
import './globals.css';

export const metadata: Metadata = {
  title: 'AgroOS',
  description: 'Agricultural management and Digital Field Passport',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: '#2f6536', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="el">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
