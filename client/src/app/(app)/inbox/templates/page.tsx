'use client';
import { useCrumbs } from '@/components/AppShell';
import { Templates } from '@/components/inbox/Templates';

export default function TemplatesPage() {
  useCrumbs('Sales Inbox', 'Email templates');
  return <Templates />;
}
