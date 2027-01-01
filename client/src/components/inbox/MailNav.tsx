import { SubItem } from '@/components/AppShell';
import { Icon, type IconName } from '@/components/icons';

export type Folder = 'inbox' | 'drafts' | 'outbox' | 'sent' | 'archive';
export const FOLDERS: [Folder, IconName, string][] = [['inbox', 'inboxTray', 'Inbox'], ['drafts', 'file', 'Drafts'], ['outbox', 'logout', 'Outbox'], ['sent', 'mail', 'Sent'], ['archive', 'archive', 'Archive']];

/** The mailbox switches folders in place. Any other page leaves out `mailbox`, and the same items become links into it. */
export function MailNav({ on, mailbox }: { on: Folder | 'templates'; mailbox?: { count: Partial<Record<Folder, number>>; canWrite: boolean; onWrite: () => void; onFolder: (f: Folder) => void } }) {
  const write = <><Icon name="plus" size={16} /> New email</>;
  return <>
    {mailbox ? <button type="button" className="btn primary" disabled={!mailbox.canWrite} onClick={mailbox.onWrite}>{write}</button> : <a className="btn primary" href="/inbox/?new=1">{write}</a>}
    {FOLDERS.map(([f, icon, label]) => <SubItem key={f} icon={icon} on={on === f} {...(mailbox ? { onClick: () => mailbox.onFolder(f) } : { href: f === 'inbox' ? '/inbox/' : `/inbox/?folder=${f}` })}>{label}{!!mailbox?.count[f] && <span className="navcount">{mailbox.count[f]}</span>}</SubItem>)}
    <div className="grp">Manage</div>
    <SubItem icon="note" on={on === 'templates'} href="/inbox/templates/">Templates</SubItem>
    <SubItem icon="settings" href="/settings/">Mailboxes</SubItem>
  </>;
}
