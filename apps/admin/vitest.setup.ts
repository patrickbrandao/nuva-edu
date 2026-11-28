import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { setCsrfToken } from './src/api/csrf';
import i18n from './src/i18n/i18n';

// Texto que não foi registrado derruba o teste: é o que acusa a tela que usa chaves de um recurso
// sem importar o módulo dele em `src/i18n/bundles/` (os textos sob demanda da spec 006, RF-05).
i18n.options.saveMissing = true;
i18n.options.missingKeyHandler = (_languages, _namespace, key, _fallback, _update, options) => {
  // Chave montada com dado da API e `defaultValue` (tipo que o site ainda não conhece) é prevista.
  if (options?.defaultValue !== undefined) return;
  throw new Error(`Tradução não registrada: ${key}`);
};

// O jsdom não tem ResizeObserver nem matchMedia; os componentes só precisam que existam.
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver = ResizeObserverStub;

window.matchMedia = (query: string): MediaQueryList =>
  ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList;

// O jsdom não calcula layout (largura 0): sem isto a casca se veria estreita e recolheria o menu.
Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
  configurable: true,
  get: () => 1280,
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  setCsrfToken(null);
  document.documentElement.removeAttribute('data-theme');
});
