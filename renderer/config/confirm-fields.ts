import {
  CONFIRM_REASON_MAX,
  type ConfirmConfig,
} from '../../src/domain-types.js';

export interface ConfirmFields {
  confirm: HTMLInputElement;
  confirmDetails: HTMLElement;
  confirmOnTimeout: HTMLSelectElement;
  confirmSecs: HTMLInputElement;
  confirmReason: HTMLInputElement;
  confirmReasonCount: HTMLElement;
}

export interface ConfirmValues {
  confirm: boolean;
  confirmSecs: number | null;
  confirmOnTimeout: 'confirm' | 'cancel';
  confirmReason: string;
}

export function showConfirmFields(
  els: ConfirmFields,
  item: Partial<ConfirmConfig> | null | undefined,
): void {
  els.confirm.checked = Boolean(item?.confirm);
  els.confirmOnTimeout.value = item?.confirmOnTimeout || 'cancel';
  els.confirmSecs.value =
    item?.confirmSecs != null ? String(item.confirmSecs) : '';
  els.confirmReason.value = item?.confirmReason ?? '';
  const count = (): void => {
    els.confirmReasonCount.textContent = `${els.confirmReason.value.length}/${CONFIRM_REASON_MAX}`;
  };
  const sync = (): void => {
    const shown = els.confirm.checked ? '' : 'none';
    els.confirmDetails.style.display = shown;
    if (els.confirmReason.parentElement)
      els.confirmReason.parentElement.style.display = shown;
  };
  count();
  sync();
  els.confirmReason.oninput = count;
  els.confirm.onchange = sync;
}

export function readConfirmFields(els: ConfirmFields): ConfirmValues {
  const secs = els.confirmSecs.value.trim();
  return {
    confirm: els.confirm.checked,
    confirmSecs: secs ? parseInt(secs, 10) : null,
    confirmOnTimeout:
      els.confirmOnTimeout.value === 'confirm' ? 'confirm' : 'cancel',
    confirmReason: els.confirmReason.value.trim(),
  };
}
