import { describe, expect, it } from 'vitest';
import { updateFailureText } from '../renderer/update-errors.js';

describe('renderer/update-errors.ts', () => {
  it('words the codes main answers with', () => {
    expect(updateFailureText('not_staged')).toBe(
      'No se pudo actualizar: la actualización ya no está preparada; busca de nuevo',
    );
    expect(updateFailureText('no_update')).toBe(
      'No se pudo actualizar: no hay ninguna actualización disponible',
    );
  });

  it('keeps any other reason, and names a missing one', () => {
    expect(updateFailureText('sin red')).toBe('No se pudo actualizar: sin red');
    expect(updateFailureText(undefined)).toBe(
      'No se pudo actualizar: desconocido',
    );
  });
});
