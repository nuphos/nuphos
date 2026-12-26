// Invisible characters the scanners must see through, by name.
export const HIDDEN: Record<string, string> = {
  'zero width space': '\u200B',
  'zero width non-joiner': '\u200C',
  'zero width joiner': '\u200D',
  'word joiner': '\u2060',
  'byte order mark': '\uFEFF',
  'right-to-left mark': '\u200F',
  'soft hyphen': '\u00AD',
  'language tag': '\u{E0041}',
  'variation selector': '\uFE0F',
  'variation selector supplement': '\u{E0100}',
}
