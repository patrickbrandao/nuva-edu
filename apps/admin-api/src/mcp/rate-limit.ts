// Conta de janela fixa por chave, em memória, para os dois limites de `/mcp` (spec 027, RNF-01 e
// RNF-05). O limitador das rotas do `api-kit` conta por operação do contrato; `/mcp` não é uma.

export interface WindowCounterOptions {
  limit: number;
  windowSeconds: number;
  /** Relógio em milissegundos; nos testes, um relógio falso. */
  now?: () => number;
  /** Intervalo da limpeza das contas vencidas, em ms. Padrão: 60 s; `0` desliga. */
  sweepIntervalMs?: number;
}

export type WindowDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface WindowCounter {
  /** Conta mais uma e diz se ela passa do limite. */
  hit(owner: string): WindowDecision;
  size(): number;
  stop(): void;
}

export function createWindowCounter(options: WindowCounterOptions): WindowCounter {
  const now = options.now ?? Date.now;
  const windows = new Map<string, { count: number; resetAt: number }>();
  const interval = options.sweepIntervalMs ?? 60_000;
  const timer =
    interval > 0
      ? setInterval(() => {
          const at = now();
          for (const [owner, window] of windows) {
            if (window.resetAt <= at) {
              windows.delete(owner);
            }
          }
        }, interval)
      : null;
  timer?.unref();
  return {
    hit(owner) {
      const at = now();
      let window = windows.get(owner);
      if (!window || window.resetAt <= at) {
        window = { count: 0, resetAt: at + options.windowSeconds * 1000 };
        windows.set(owner, window);
      }
      window.count += 1;
      if (window.count <= options.limit) {
        return { allowed: true };
      }
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt - at) / 1000)),
      };
    },
    size: () => windows.size,
    stop() {
      if (timer) {
        clearInterval(timer);
      }
    },
  };
}
