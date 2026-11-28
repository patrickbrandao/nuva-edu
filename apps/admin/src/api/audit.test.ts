import { describe, expect, it } from 'vitest';
import { auditCsvFileName, fileNameFromDisposition } from './audit';

describe('nome do arquivo da exportação da auditoria', () => {
  it('lê filename simples, com e sem aspas', () => {
    expect(fileNameFromDisposition('attachment; filename="auditoria-2026-11-28.csv"')).toBe(
      'auditoria-2026-11-28.csv',
    );
    expect(fileNameFromDisposition('attachment; filename=auditoria.csv')).toBe('auditoria.csv');
  });

  it('prefere filename* e cai no simples quando a codificação é inválida', () => {
    expect(
      fileNameFromDisposition(
        'attachment; filename="a.csv"; filename*=UTF-8\'\'auditoria%20de%20mar%C3%A7o.csv',
      ),
    ).toBe('auditoria de março.csv');
    expect(
      fileNameFromDisposition('attachment; filename="a.csv"; filename*=UTF-8\'\'%E0%A4%A'),
    ).toBe('a.csv');
  });

  it('tira separadores de caminho e devolve undefined sem nome', () => {
    expect(fileNameFromDisposition('attachment; filename="../../etc/passwd"')).toBe(
      '.._.._etc_passwd',
    );
    expect(fileNameFromDisposition('attachment')).toBeUndefined();
    expect(fileNameFromDisposition(null)).toBeUndefined();
  });

  it('nome padrão leva a data do dia', () => {
    expect(auditCsvFileName(new Date('2026-11-28T15:00:00Z'))).toBe('auditoria-2026-11-28.csv');
  });
});
