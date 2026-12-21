import { iconButton } from '../icon.js';
import {
  AFTER_RUN_LABEL,
  OP_LABEL,
  singleModeWarning,
} from './command-node.js';
import {
  DEFAULT_COMMAND_READY_TIMEOUT_SECS,
  MAX_COMMAND_READY_DELAY_SECS,
  MAX_COMMAND_READY_PATTERN_LENGTH,
  MAX_COMMAND_READY_TIMEOUT_SECS,
  parseNodeRef,
  pipelineRefKey,
} from '../../src/pipeline-graph.js';
import type {
  CommandAfterRun,
  CommandNodeOp,
  CommandNodeRef,
  CommandReadyCondition,
  Group,
} from '../../src/domain-types.js';
import {
  lifecycleOf,
  PERSISTENT_LIFECYCLE,
} from '../../src/command-lifecycle.js';

interface InspectorTarget {
  ref: CommandNodeRef;
  name: string;
  group: Group | null;
  locked: boolean;
}

export interface CommandInspectorDeps {
  onClose(): void;
  onChange(previousKey: string, next: CommandNodeRef): string | null;
}

export interface CommandInspector {
  element: HTMLElement;
  show(target: InspectorTarget | null): void;
  focus(): void;
}

type ReadyKind = CommandReadyCondition['on'];

const READY_LABEL: Record<ReadyKind, string> = {
  spawn: 'Al arrancar el proceso',
  port: 'Escucha el puerto',
  log: 'Aparece en el log',
  delay: 'Tras N segundos',
  check: 'Su comprobación pasa',
};

const DEFAULT_DELAY_SECS = 5;

let instances = 0;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function radio(name: string, value: string, label: string, checked: boolean) {
  const wrap = el('label', 'pl-inspector-choice');
  const input = el('input', '');
  input.type = 'radio';
  input.name = name;
  input.value = value;
  input.checked = checked;
  wrap.append(input, el('span', '', label));
  return { wrap, input };
}

function numberInput(label: string, min: number, max: number) {
  const input = el('input', 'pl-inspector-input');
  input.type = 'number';
  input.min = String(min);
  input.max = String(max);
  input.step = '1';
  input.inputMode = 'numeric';
  input.setAttribute('aria-label', label);
  return input;
}

function fieldset(legend: string): HTMLFieldSetElement {
  const set = el('fieldset', 'pl-inspector-field');
  set.append(el('legend', 'pl-inspector-legend', legend));
  return set;
}

function readNumber(input: HTMLInputElement): number | null {
  const text = input.value.trim();
  return text === '' ? null : Number(text);
}

export function createCommandInspector(
  deps: CommandInspectorDeps,
): CommandInspector {
  const id = `pl-inspector-${++instances}`;
  const element = el('aside', 'pl-inspector');
  element.hidden = true;
  let current: InspectorTarget | null = null;
  let shownJson = '';
  let firstControl: HTMLElement | null = null;

  element.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    deps.onClose();
  });

  function build(target: InspectorTarget): void {
    const { ref } = target;
    const groupName = target.group?.name ?? '';
    element.setAttribute('aria-label', `Ajustes de «${target.name}»`);
    const head = el('div', 'pl-inspector-head');
    const titles = el('div', 'pl-inspector-titles');
    titles.append(el('h3', 'pl-inspector-title', target.name));
    const sub = el(
      'p',
      'pl-inspector-sub',
      `Comando del grupo ${groupName} · `,
    );
    const command = target.group?.commands.find(
      (candidate) => candidate.id === ref.commandId,
    );
    const lifecycle = command ? lifecycleOf(command) : PERSISTENT_LIFECYCLE;
    sub.append(
      el(
        'span',
        'pl-inspector-persistent',
        lifecycle.persistent ? 'persistente' : 'termina y sigue fuera',
      ),
    );
    titles.append(sub);
    const close = iconButton('x', 'Cerrar ajustes', 'pipeline-icon-btn');
    close.addEventListener('click', () => deps.onClose());
    head.append(titles, close);

    const form = el('fieldset', 'pl-inspector-form');
    form.disabled = target.locked;

    const ops = fieldset('Operación');
    ops.classList.add('is-segmented');
    const opInputs = (Object.keys(OP_LABEL) as CommandNodeOp[]).map((op) => {
      const choice = radio(`${id}-op`, op, OP_LABEL[op], ref.op === op);
      ops.append(choice.wrap);
      return choice.input;
    });

    const ready = fieldset('Listo cuando');
    const port = numberInput('Puerto', 1, 65535);
    port.placeholder = 'cualquiera';
    port.value =
      ref.ready.on === 'port' && ref.ready.port !== null
        ? String(ref.ready.port)
        : '';
    const pattern = el('input', 'pl-inspector-input is-pattern');
    pattern.type = 'text';
    pattern.maxLength = MAX_COMMAND_READY_PATTERN_LENGTH;
    pattern.placeholder = 'listening';
    pattern.setAttribute('aria-label', 'Texto o regex del log');
    pattern.value = ref.ready.on === 'log' ? ref.ready.pattern : '';
    const secs = numberInput('Segundos', 1, MAX_COMMAND_READY_DELAY_SECS);
    secs.value = String(
      ref.ready.on === 'delay' ? ref.ready.secs : DEFAULT_DELAY_SECS,
    );
    const extras: Partial<Record<ReadyKind, HTMLInputElement>> = {
      port,
      log: pattern,
      delay: secs,
    };
    const readyInputs = (Object.keys(READY_LABEL) as ReadyKind[]).map((on) => {
      const choice = radio(
        `${id}-ready`,
        on,
        READY_LABEL[on],
        ref.ready.on === on,
      );
      choice.wrap.hidden =
        on === 'check' && lifecycle.check === null && ref.ready.on !== 'check';
      const extra = extras[on];
      if (extra) {
        const claim = (): void => {
          if (choice.input.checked) return;
          choice.input.checked = true;
          commit(true);
        };
        extra.addEventListener('input', claim);
        choice.wrap.append(extra);
      }
      ready.append(choice.wrap);
      return choice.input;
    });

    const timeout = fieldset('Tiempo máximo hasta estar listo');
    const timeoutRow = el('div', 'pl-inspector-row');
    const timeoutSecs = numberInput(
      'Segundos como máximo',
      1,
      MAX_COMMAND_READY_TIMEOUT_SECS,
    );
    timeoutSecs.value = String(
      ref.readyTimeoutSecs ?? DEFAULT_COMMAND_READY_TIMEOUT_SECS,
    );
    timeoutSecs.disabled = ref.readyTimeoutSecs === null;
    const unlimitedWrap = el('label', 'pl-inspector-choice');
    const unlimited = el('input', '');
    unlimited.type = 'checkbox';
    unlimited.checked = ref.readyTimeoutSecs === null;
    unlimitedWrap.append(unlimited, el('span', '', 'sin límite'));
    timeoutRow.append(
      timeoutSecs,
      el('span', 'pl-inspector-unit', 's'),
      unlimitedWrap,
    );
    timeout.append(
      timeoutRow,
      el('p', 'pl-inspector-hint', 'Si vence, el paso falla.'),
    );

    const after = fieldset('Al terminar el workflow');
    const afterInputs = (Object.keys(AFTER_RUN_LABEL) as CommandAfterRun[]).map(
      (value) => {
        const choice = radio(
          `${id}-after`,
          value,
          AFTER_RUN_LABEL[value],
          ref.afterRun === value,
        );
        after.append(choice.wrap);
        return choice.input;
      },
    );

    const error = el('p', 'pl-inspector-error');
    error.setAttribute('role', 'alert');
    error.id = `${id}-error`;

    const warning = el('p', 'pl-inspector-warning');
    warning.hidden = !(target.group?.mode === 'single');
    warning.textContent = singleModeWarning(groupName);

    form.append(ops, ready, timeout, after);

    function paintMode(): void {
      const op = opInputs.find((input) => input.checked)?.value;
      const waits = op !== 'stop';
      ready.hidden = !waits;
      timeout.hidden = !waits;
      after.hidden = !waits;
      warning.hidden = !(waits && target.group?.mode === 'single');
      timeoutSecs.disabled = unlimited.checked;
    }

    function candidate(): unknown {
      const on = readyInputs.find((input) => input.checked)?.value as
        ReadyKind | undefined;
      const readyValue =
        on === 'port'
          ? { on, port: readNumber(port) }
          : on === 'log'
            ? { on, pattern: pattern.value }
            : on === 'delay'
              ? { on, secs: readNumber(secs) }
              : { on };
      const op = opInputs.find((input) => input.checked)?.value;
      const saved = current?.ref ?? ref;
      if (op === 'stop') return { ...saved, op };
      return {
        kind: 'command',
        groupId: ref.groupId,
        commandId: ref.commandId,
        op,
        ready: readyValue,
        readyTimeoutSecs: unlimited.checked ? null : readNumber(timeoutSecs),
        afterRun: afterInputs.find((input) => input.checked)?.value,
      };
    }

    function showError(text: string): void {
      error.textContent = text;
      const invalid = text !== '';
      for (const input of [port, pattern, secs, timeoutSecs]) {
        if (invalid) input.setAttribute('aria-describedby', error.id);
        else input.removeAttribute('aria-describedby');
      }
    }

    function commit(quiet = false): void {
      paintMode();
      const parsed = parseNodeRef(candidate());
      if (!parsed.ok) {
        if (!quiet) showError(parsed.error);
        return;
      }
      const next = parsed.value as CommandNodeRef;
      const before = { target: current, json: shownJson };
      const previousKey = pipelineRefKey(current?.ref ?? ref);
      if (current) current = { ...current, ref: next };
      shownJson = JSON.stringify(next);
      const refused = deps.onChange(previousKey, next);
      if (refused !== null) {
        current = before.target;
        shownJson = before.json;
        showError(refused);
        return;
      }
      showError('');
    }

    form.addEventListener('change', () => commit());
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        commit();
      }
    });

    paintMode();
    firstControl =
      opInputs.find((input) => input.checked) ?? opInputs[0] ?? null;
    element.replaceChildren(head, form, error, warning);
  }

  return {
    element,
    show: (target) => {
      if (!target) {
        current = null;
        shownJson = '';
        element.hidden = true;
        return;
      }
      const json = JSON.stringify(target.ref);
      const sameNode =
        current !== null &&
        json === shownJson &&
        current.name === target.name &&
        current.locked === target.locked &&
        current.group === target.group;
      current = target;
      element.hidden = false;
      if (sameNode) return;
      shownJson = json;
      build(target);
    },
    focus: () => firstControl?.focus({ preventScroll: true }),
  };
}
