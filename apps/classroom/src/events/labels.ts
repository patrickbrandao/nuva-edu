import type { EventCardLabels } from '@nuva-edu/ui';
import { useTranslation } from 'react-i18next';

/** Textos comuns dos cartões de evento. */
export function useEventCardLabels(): EventCardLabels {
  const { t } = useTranslation();
  return {
    region: t('events.card.region'),
    statuses: {
      upcoming: t('events.statuses.upcoming'),
      live: t('events.statuses.live'),
      past: t('events.statuses.past'),
      canceled: t('events.statuses.canceled'),
    },
    kinds: {
      live: t('events.kinds.live'),
      meeting: t('events.kinds.meeting'),
      workshop: t('events.kinds.workshop'),
      other: t('events.kinds.other'),
    },
    join: t('events.join.button'),
    details: t('events.card.details'),
    recording: t('events.card.recording'),
    blockedTitle: t('events.blocked.title'),
    blockedText: t('events.blocked.text'),
    newTabLabel: t('common.newTab'),
  };
}
