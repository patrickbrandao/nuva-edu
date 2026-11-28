import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import ptBR from '../locales/pt-BR.json';

/** Idioma único do MVP (spec 006, RF-05). Idioma novo: um arquivo em `locales/` e uma linha aqui. */
export const DEFAULT_LOCALE = 'pt-BR';
export const resources = { [DEFAULT_LOCALE]: { translation: ptBR } } as const;

// Os textos de base vão no pacote inicial do site, então a inicialização é síncrona: a primeira
// pintura já sai traduzida.
void i18n.use(initReactI18next).init({
  resources,
  lng: DEFAULT_LOCALE,
  fallbackLng: DEFAULT_LOCALE,
  initAsync: false,
  interpolation: { escapeValue: false },
});

/**
 * Acrescenta os textos de um recurso (spec 006, RF-05 e RNF-03). `locales/pt-BR.json` leva só o
 * que o JavaScript inicial usa; os textos das telas carregadas sob demanda ficam em
 * `locales/pt-BR/<recurso>.json`, e cada um entra por um módulo de `i18n/bundles/`, importado
 * pelos arquivos que usam as chaves `<recurso>.*`. Assim o texto viaja no mesmo pedaço que a
 * tela, e já está registrado, de forma síncrona, quando ela é desenhada.
 */
export function addTranslations(bundle: Record<string, object>): void {
  i18n.addResourceBundle(DEFAULT_LOCALE, 'translation', bundle, true, false);
}

export default i18n;
