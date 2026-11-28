/** Fuso do navegador (spec 018, "Regras": horários guardados em UTC e exibidos no fuso de quem vê). */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
