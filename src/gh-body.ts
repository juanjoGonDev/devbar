/**
 * What GitHub accepts as an issue body, shared by the review in the dialog
 * and the main process that hands it to gh: both judge a text the same way.
 */

/** GitHub refuses an issue body over 65 536 characters. */
export const GH_BODY_LIMIT = 65_536;
/** Room under the limit for gh's cut note and any counting slack. */
const GH_BODY_MARGIN = 512;
/** The longest body gh is handed as is (the review may edit it). */
export const GH_BODY_MAX = GH_BODY_LIMIT - GH_BODY_MARGIN;

export const GH_BODY_EMPTY = 'El texto está vacío';
export const GH_BODY_TOO_LONG = 'El texto supera el límite de GitHub';

/** Why gh may not publish `body`, or null when it may. */
export function ghBodyError(body: unknown): string | null {
  if (typeof body !== 'string' || !body.trim()) return GH_BODY_EMPTY;
  return body.length > GH_BODY_MAX ? GH_BODY_TOO_LONG : null;
}

/** GitHub refuses an issue title over 256 characters. */
export const GH_TITLE_MAX = 256;
const GH_TITLE_EMPTY = 'El título está vacío';
const GH_TITLE_TOO_LONG = 'El título supera el límite de GitHub';

/** Why gh may not publish `title`, or null when it may. */
export function ghTitleError(title: unknown): string | null {
  if (typeof title !== 'string' || !title.trim()) return GH_TITLE_EMPTY;
  return title.length > GH_TITLE_MAX ? GH_TITLE_TOO_LONG : null;
}
