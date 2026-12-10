export function typedInTerminal(event: Event): boolean {
  const target = event.target;
  return target instanceof Element && target.closest('#terminal') !== null;
}
