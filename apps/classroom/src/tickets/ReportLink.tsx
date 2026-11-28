import { AdminButton, ReportLinkDialog, useToast } from '@nuva-edu/ui';
import { Flag } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import {
  type BrokenLinkReport,
  type ReportTarget,
  reportBrokenLink,
  ticketError,
  ticketPath,
  useTicketMutation,
} from './queries';

interface ReportLinkProps {
  target: ReportTarget;
  /** Curso (na aula) ou ebook. */
  product: string;
  /** Nome da aula; ausente no ebook. */
  lesson?: string | undefined;
  /** Link que o aluno vê (o vídeo da aula); o servidor é quem grava o link no chamado. */
  link?: string | null | undefined;
  /** Nome acessível do botão quando há vários na tela (um por ebook). */
  buttonLabel?: string | undefined;
}

/**
 * "Reportar problema" do player e do ebook (spec 023, RF-04): o servidor preenche o chamado
 * `broken_link`; daqui só sai a observação. `201` abre um chamado; `200` com `merged: true` soma
 * o relato a um chamado que já existia, e o aluno passa a acompanhá-lo.
 */
export function ReportLink({ target, product, lesson, link, buttonLabel }: ReportLinkProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const mutation = useTicketMutation<BrokenLinkReport>();
  const isLesson = target.kind === 'lesson';

  return (
    <>
      <AdminButton
        icon={<Flag size={14} aria-hidden="true" />}
        aria-label={buttonLabel}
        onClick={() => {
          mutation.reset();
          setOpen(true);
        }}
      >
        {t('tickets.report.button')}
      </AdminButton>
      <ReportLinkDialog
        open={open}
        onClose={() => setOpen(false)}
        busy={mutation.isPending}
        error={mutation.error ? ticketError(t, mutation.error) : undefined}
        product={product}
        lesson={lesson ?? t('tickets.report.ebookFile')}
        link={link || t('tickets.report.linkAuto')}
        labels={{
          title: t('tickets.report.title'),
          description: t('tickets.report.description'),
          productLabel: isLesson ? t('tickets.report.course') : t('tickets.report.ebook'),
          lessonLabel: isLesson ? t('tickets.report.lesson') : t('tickets.report.content'),
          linkLabel: t('tickets.report.link'),
          messageLabel: t('tickets.report.note'),
          messageHint: t('tickets.report.noteHint'),
          submit: t('tickets.report.submit'),
          sending: t('tickets.report.sending'),
          cancel: t('tickets.report.cancel'),
          close: t('tickets.report.cancel'),
        }}
        onSubmit={(note) =>
          mutation.mutate((api) => reportBrokenLink(api, target, note), {
            onSuccess: ({ ticket, merged }) => {
              setOpen(false);
              toast.success(
                merged
                  ? t('tickets.report.merged', {
                      number: ticket.number,
                      count: ticket.reportsCount,
                    })
                  : t('tickets.report.created', { number: ticket.number }),
                {
                  id: `report-link-${target.id}`,
                  action: {
                    label: t('tickets.report.view'),
                    onClick: () => void navigate(ticketPath(ticket.id)),
                  },
                },
              );
            },
          })
        }
      />
    </>
  );
}
