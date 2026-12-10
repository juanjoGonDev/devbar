/** What a service's log says when its stop gave up: its root exited
 * (stuck «Deteniendo…», forced by a retry) or still runs. */
export const STOP_STUCK =
  '■ No se pudo detener del todo: queda algún proceso. Pulsa «Forzar la detención» para terminarlo.';
export const STOP_FAILED =
  '■ No se pudo detener. Pulsa Detener para intentarlo de nuevo.';
/** Running, or still on its way out after a stop. */
export const live = (status: string): boolean =>
  status === 'running' || status === 'stopping';
