import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

const gzipAsync = promisify(gzip)

/** Kleine Antworten lohnen das Komprimieren nicht. */
export const MIN_KOMPRESSION_BYTES = 1024

/** WOPI spricht mit Collabora – dort bleibt alles, wie es ist. */
const AUSGENOMMEN = /^\/wopi\//

export interface KompressionsAnfrage {
  path: string
  acceptEncoding: string | undefined
  /** Bereits gesetzte Kopfzeilen der Antwort. */
  contentEncoding: string | undefined
  status: number
}

/**
 * Wählt den Antwortkörper aus, der komprimiert werden soll: HTML-Seiten (Zeichenkette)
 * und JSON (einfache Objekte/Arrays). Dateien, Streams, Buffer und Fehler bleiben
 * unverändert; ebenso alles, wenn der Client kein gzip annimmt.
 */
export function komprimierbarerText(anfrage: KompressionsAnfrage, body: unknown): { text: string; json: boolean } | null {
  if (anfrage.status === 204 || anfrage.status === 304 || anfrage.status >= 400) return null
  if (anfrage.contentEncoding) return null
  if (AUSGENOMMEN.test(anfrage.path)) return null
  if (!/\bgzip\b/i.test(anfrage.acceptEncoding ?? '')) return null

  let text: string
  let json = false
  if (typeof body === 'string') {
    text = body
  } else if (
    body !== null &&
    typeof body === 'object' &&
    (Array.isArray(body) || Object.getPrototypeOf(body) === Object.prototype)
  ) {
    text = JSON.stringify(body)
    json = true
  } else {
    return null
  }
  // Länge in Zeichen genügt als grobe Grenze.
  if (text.length < MIN_KOMPRESSION_BYTES) return null
  return { text, json }
}

export function komprimieren(text: string): Promise<Buffer> {
  // Stufe 5: kaum größer als 9, aber deutlich schneller.
  return gzipAsync(text, { level: 5 })
}
