import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import { Feedback } from '@/components/Feedback';
import './globals.css';

const inter = localFont({ src: './fonts/inter-latin.woff2', weight: '100 900', variable: '--inter', display: 'swap' });
export const metadata: Metadata = { title: 'Salesync', description: 'Sales CRM' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#1f1d52' };
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" className={inter.variable}><body>{children}<Feedback /></body></html>;
}
