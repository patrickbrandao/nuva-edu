/*
 * Coluna das páginas do aluno: a mesma largura em todas as telas, para o título e a trilha não
 * mudarem de lugar ao navegar, e o mesmo espaço entre as seções. Listas e telas de leitura ou de
 * formulário limitam só o conteúdo, alinhado à esquerda dentro da coluna.
 */
export const PAGE = 'mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6';
/** Listas (fórum, suporte, calendário, compras, anotações). */
export const PAGE_MEDIUM = `${PAGE} *:max-w-4xl`;
/** Leitura e formulários (conta, novidades, termos, notificações). */
export const PAGE_NARROW = `${PAGE} *:max-w-3xl`;
