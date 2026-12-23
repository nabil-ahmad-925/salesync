import type { ReactNode } from 'react';
import { AppShell } from '@/components/AppShell';
import { RefProvider } from '@/components/Ref';

export default function AppLayout({ children }: { children: ReactNode }) {
  return <AppShell><RefProvider>{children}</RefProvider></AppShell>;
}
