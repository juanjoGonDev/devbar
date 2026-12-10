export function typedInTerminal(event: Event): boolean {
  const target = event.target;
  return target instanceof Element && target.closest('#terminal') !== null;
}

export function lineViewHidden(): boolean {
  return document.body.classList.contains('terminal-mode');
}
