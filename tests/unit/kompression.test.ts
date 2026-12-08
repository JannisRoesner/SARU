import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { komprimierbarerText, komprimieren } from '../../server/utils/kompression'

const anfrage = {
  path: '/materialien',
  acceptEncoding: 'gzip, deflate, br',
  contentEncoding: undefined,
  status: 200,
}
const gross = 'x'.repeat(5000)

describe('komprimierbarerText', () => {
  it('komprimiert HTML und JSON ab einer Mindestgröße', () => {
    expect(komprimierbarerText(anfrage, gross)).toEqual({ text: gross, json: false })
    expect(komprimierbarerText(anfrage, { items: [gross] })).toEqual({
      text: JSON.stringify({ items: [gross] }),
      json: true,
    })
    expect(komprimierbarerText(anfrage, 'klein')).toBeNull()
  })

  it('lässt Dateien, Streams, Fehler und null unverändert', () => {
    expect(komprimierbarerText(anfrage, Buffer.from(gross))).toBeNull()
    expect(komprimierbarerText(anfrage, new Error(gross))).toBeNull()
    expect(komprimierbarerText(anfrage, null)).toBeNull()
  })

  it('respektiert Client, bestehende Kodierung, Fehlerstatus und WOPI', () => {
    expect(komprimierbarerText({ ...anfrage, acceptEncoding: 'br' }, gross)).toBeNull()
    expect(komprimierbarerText({ ...anfrage, acceptEncoding: undefined }, gross)).toBeNull()
    expect(komprimierbarerText({ ...anfrage, contentEncoding: 'gzip' }, gross)).toBeNull()
    expect(komprimierbarerText({ ...anfrage, status: 500 }, gross)).toBeNull()
    expect(komprimierbarerText({ ...anfrage, path: '/wopi/files/abc' }, gross)).toBeNull()
  })

  it('liefert gültiges gzip', async () => {
    const gepackt = await komprimieren(gross)
    expect(gepackt.length).toBeLessThan(gross.length / 10)
    expect(gunzipSync(gepackt).toString()).toBe(gross)
  })
})
