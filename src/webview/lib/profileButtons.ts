/**
 * Whether the "several profiles match" banner offers one button per profile (#983).
 * Two or three names fit on the banner; with more, or with none reported, one
 * "Choose profile" button opens the picker as before.
 */
export function profileButtons(names: readonly string[]): boolean {
  return names.length >= 2 && names.length <= 3;
}
