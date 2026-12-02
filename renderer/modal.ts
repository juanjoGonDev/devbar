/**
 * The two ways out of a dialog: the controls marked `data-close`, and a
 * click on the backdrop. Only a press that STARTED on the backdrop counts:
 * selecting text inside and releasing outside is not a click outside.
 * `keepOpen` vetoes the backdrop while the dialog holds unsaved work.
 */
export function wireModal(
  dialog: HTMLDialogElement,
  { keepOpen }: { keepOpen?: () => boolean } = {},
): void {
  dialog.querySelectorAll<HTMLElement>('[data-close]').forEach((button) => {
    button.addEventListener('click', () => dialog.close());
  });
  let pressedOnBackdrop = false;
  dialog.addEventListener('mousedown', (event) => {
    pressedOnBackdrop = event.target === dialog;
  });
  dialog.addEventListener('click', (event) => {
    const outside = pressedOnBackdrop && event.target === dialog;
    pressedOnBackdrop = false;
    if (outside && !keepOpen?.()) dialog.close();
  });
}
