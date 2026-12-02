/** Main's machine codes for an update that could not run, in words. */
const CODES: Record<string, string> = {
  not_staged: 'la actualización ya no está preparada; busca de nuevo',
  no_update: 'no hay ninguna actualización disponible',
};

/** «No se pudo actualizar: …» with a readable reason. */
export function updateFailureText(error: unknown): string {
  const reason =
    typeof error === 'string' && error
      ? (CODES[error] ?? error)
      : 'desconocido';
  return `No se pudo actualizar: ${reason}`;
}
