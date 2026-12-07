import { describe, expect, it } from 'vitest'
import { entferneJsonNullbytes, entferneNullbytes } from '../../server/utils/nullbytes'
import { extractText } from '../../server/services/extraction.service'

describe('entferneNullbytes', () => {
  it('entfernt U+0000 aus Text', () => {
    expect(entferneNullbytes('Zell\u0000atmung\u0000')).toBe('Zellatmung')
  })

  it('lässt Text ohne Nullbytes unverändert', () => {
    expect(entferneNullbytes('Größe – Übung')).toBe('Größe – Übung')
  })
})

describe('entferneJsonNullbytes', () => {
  it('entfernt \\u0000-Escapes aus serialisiertem JSON', () => {
    const json = JSON.stringify({ titel: 'Säure\u0000Base', liste: ['a\u0000'] })
    expect(json).toContain('\\u0000')
    expect(JSON.parse(entferneJsonNullbytes(json))).toEqual({ titel: 'SäureBase', liste: ['a'] })
  })

  it('lässt einen maskierten Backslash vor „u0000“ stehen', () => {
    const json = JSON.stringify({ pfad: 'C:\\u0000' })
    expect(entferneJsonNullbytes(json)).toBe(json)
    // Ungerade Anzahl: maskierter Backslash + echtes Escape.
    const gemischt = JSON.stringify({ x: '\\\u0000' })
    expect(JSON.parse(entferneJsonNullbytes(gemischt))).toEqual({ x: '\\' })
  })
})

describe('extractText mit Nullbytes', () => {
  it('liefert extrahierten Text ohne Nullbytes', async () => {
    const result = await extractText(Buffer.from('Chemie\u0000 Materialien', 'utf8'), 'notiz.txt')
    expect(result.status).toBe('erfolgreich')
    expect(result.text).toBe('Chemie Materialien')
  })
})
