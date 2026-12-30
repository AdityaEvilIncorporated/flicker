/** The restaurant's look on the pages diners see. The colours of each theme are in `ui/look`. */
export const THEMES = ['plain', 'warm', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

export interface Look {
  readonly theme: Theme;
  /** Photos of dishes. Off: diners are not given any. */
  readonly showPhotos: boolean;
  /** Photo ids. A diner's phone asks `/api/public/<code>/docks/menu/photos/<id>` for them. */
  readonly logoId: string | null;
  readonly coverId: string | null;
}

/** What a restaurant that never chose has: the pages as they were. */
export const PLAIN_LOOK: Look = { theme: 'plain', showPhotos: true, logoId: null, coverId: null };
