/**
 * PostgreSQL kann das Zeichen U+0000 weder in `text`/`varchar` noch in `json`/`jsonb`
 * speichern („invalid byte sequence for encoding UTF8: 0x00“ bzw. „unsupported Unicode
 * escape sequence“). Manche PDFs liefern es dennoch in ihrer Textebene oder in den
 * Metadaten – solche Zeichen werden deshalb vor dem Speichern entfernt.
 */

const NULLBYTE = '\u0000'

/** `\u0000`-Escapes in JSON-Text, sofern der Backslash selbst nicht maskiert ist. */
const JSON_NULL_ESCAPES = /(?<!\\)((?:\\\\)*)\\u0000/gi

export function entferneNullbytes(text: string): string {
  return text.includes(NULLBYTE) ? text.replaceAll(NULLBYTE, '') : text
}

/** Entfernt Nullbytes aus serialisiertem JSON – roh und als `\u0000`-Escape. */
export function entferneJsonNullbytes(json: string): string {
  const ohneRoh = entferneNullbytes(json)
  return /\\u0000/i.test(ohneRoh) ? ohneRoh.replace(JSON_NULL_ESCAPES, '$1') : ohneRoh
}
