import { AdminCard, PageTitle, TextLink } from '@nuva-edu/ui';
import { useTranslation } from 'react-i18next';
import { usePageMeta } from '../lib/usePageMeta';
import { RequireSession } from '../session/RequireSession';
import { NOTIFICATION_PREFS_PATH } from '../shell/navigation';
import { PAGE_NARROW } from '../shell/page';

const SECTIONS = [
  { path: '/conta/perfil', title: 'account.profile', text: 'account.profileText' },
  { path: '/conta/acesso', title: 'account.access', text: 'account.accessText' },
  {
    path: NOTIFICATION_PREFS_PATH,
    title: 'notifications.preferences.title',
    text: 'notifications.preferences.accountText',
  },
] as const;

/** `/conta`: entrada das configurações da conta (spec 006, `/conta/*`). */
export function AccountPage() {
  const { t } = useTranslation();
  usePageMeta(t('account.title'), t('account.description'));
  return (
    <RequireSession>
      {() => (
        <div className={PAGE_NARROW}>
          <PageTitle>{t('account.title')}</PageTitle>
          <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2">
            {SECTIONS.map((section) => (
              <li key={section.path}>
                <AdminCard pad className="flex h-full flex-col gap-1">
                  <TextLink href={section.path} className="text-sm font-medium">
                    {t(section.title)}
                  </TextLink>
                  <span className="text-[13px] text-ink-3">{t(section.text)}</span>
                </AdminCard>
              </li>
            ))}
          </ul>
        </div>
      )}
    </RequireSession>
  );
}
