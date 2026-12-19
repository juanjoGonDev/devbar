import type {
  CommandAfterRun,
  CommandNodeOp,
  CommandNodeRef,
  CommandReadyCondition,
} from '../../src/domain-types.js';

export const OP_LABEL: Record<CommandNodeOp, string> = {
  start: 'Arrancar',
  stop: 'Detener',
  restart: 'Reiniciar',
};

export const AFTER_RUN_LABEL: Record<CommandAfterRun, string> = {
  keep: 'Dejar en marcha',
  stopIfStartedHere: 'Detenerlo si lo arrancó este workflow',
};

function readySummary(ready: CommandReadyCondition): string {
  switch (ready.on) {
    case 'spawn':
      return 'listo: al arrancar';
    case 'port':
      return ready.port === null
        ? 'listo: cualquier puerto'
        : `listo: :${ready.port}`;
    case 'log':
      return `listo: /${ready.pattern}/`;
    case 'delay':
      return `listo: tras ${ready.secs} s`;
    case 'check':
      return 'listo: su comprobación pasa';
  }
}

export function waitsForReady(ref: CommandNodeRef): boolean {
  return ref.op !== 'stop';
}

export function commandLine(ref: CommandNodeRef): string {
  return waitsForReady(ref)
    ? `${OP_LABEL[ref.op]} · ${readySummary(ref.ready)}`
    : OP_LABEL[ref.op];
}

export function singleModeWarning(groupName: string): string {
  return `Arrancarlo detendrá los otros comandos de «${groupName}» que estén en marcha`;
}
