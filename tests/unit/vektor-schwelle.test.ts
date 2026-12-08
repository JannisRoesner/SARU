import { describe, expect, it } from 'vitest'
import {
  vektorSchwelleFuer,
  vektorTrefferAuswaehlen,
  type VektorKandidat,
} from '../../server/services/search/vektor-schwelle'

function kandidat(entityId: string, score: number, extra: Partial<VektorKandidat> = {}): VektorKandidat {
  return { id: `${entityId}-${score}`, entityType: 'material', entityId, bild: false, score, ...extra }
}

const GEMMA = { minText: 0.7, minBild: 0.65, maxAbstand: 0.08 }

describe('vektorSchwelleFuer', () => {
  it('kennt EmbeddingGemma unter der gespeicherten Index-Kennung', () => {
    expect(vektorSchwelleFuer('embeddinggemma-2 [Prompt v1]')).toEqual(GEMMA)
    expect(vektorSchwelleFuer('embeddinggemma')).toEqual(GEMMA)
  })

  it('setzt für unvermessene Modelle keine Schwelle', () => {
    expect(vektorSchwelleFuer('text-embedding-3-small')).toBeNull()
    expect(vektorSchwelleFuer('qwen3-embedding:8b [Prompt v1]')).toBeNull()
    expect(vektorSchwelleFuer(null)).toBeNull()
  })
})

describe('vektorTrefferAuswaehlen', () => {
  it('verwirft bei Unsinn alle Treffer unter dem Mindestwert', () => {
    const rauschen = [0.69, 0.68, 0.66, 0.64].map((s, i) => kandidat(`e${i}`, s))
    expect(vektorTrefferAuswaehlen(rauschen, GEMMA, 50)).toEqual([])
  })

  it('schneidet den schwachen Schwanz relativ zum besten Treffer ab', () => {
    const treffer = vektorTrefferAuswaehlen(
      [kandidat('a', 0.82), kandidat('b', 0.76), kandidat('c', 0.74), kandidat('d', 0.72)],
      GEMMA,
      50,
    )
    // Grenze = max(0,70; 0,82 − 0,08) = 0,74
    expect(treffer.map((t) => t.entityId)).toEqual(['a', 'b', 'c'])
  })

  it('behält je Eintrag nur den ähnlichsten Abschnitt', () => {
    const treffer = vektorTrefferAuswaehlen(
      [kandidat('a', 0.75, { id: 'a-1' }), kandidat('a', 0.8, { id: 'a-2' }), kandidat('b', 0.77)],
      GEMMA,
      50,
    )
    expect(treffer).toHaveLength(2)
    expect(treffer[0]).toMatchObject({ entityId: 'a', bestDocument: 'a-2', score: 0.8 })
  })

  it('misst Seitenbilder an ihrer eigenen Grenze', () => {
    const treffer = vektorTrefferAuswaehlen(
      [kandidat('text', 0.8), kandidat('bild', 0.68, { bild: true }), kandidat('blass', 0.6, { bild: true })],
      GEMMA,
      50,
    )
    // Ein Bild mit 0,68 liegt unter der Textgrenze (0,72), passt aber zur Bildskala.
    expect(treffer.map((t) => t.entityId)).toEqual(['text', 'bild'])
  })

  it('gibt dem stärksten Treffer volle Stärke und dem an der Grenze keine', () => {
    const treffer = vektorTrefferAuswaehlen([kandidat('a', 0.8), kandidat('b', 0.72)], GEMMA, 50)
    expect(treffer[0]!.strength).toBeCloseTo(1)
    expect(treffer[1]!.strength).toBeCloseTo(0)
  })

  it('begrenzt die Anzahl und sortiert absteigend', () => {
    const kandidaten = Array.from({ length: 10 }, (_, i) => kandidat(`e${i}`, 0.71 + i * 0.005))
    const treffer = vektorTrefferAuswaehlen(kandidaten, GEMMA, 3)
    expect(treffer.map((t) => t.entityId)).toEqual(['e9', 'e8', 'e7'])
  })

  it('lässt ohne Schwelle alle Einträge durch und bewertet sie wie bisher am Durchschnitt', () => {
    const treffer = vektorTrefferAuswaehlen(
      [kandidat('a', 0.5), kandidat('b', 0.3), kandidat('c', 0.1)],
      null,
      50,
    )
    expect(treffer.map((t) => t.entityId)).toEqual(['a', 'b', 'c'])
    // Durchschnitt 0,3: a ganz oben, b genau am Durchschnitt, c darunter.
    expect(treffer[0]!.strength).toBeCloseTo(1)
    expect(treffer[1]!.strength).toBeCloseTo(0)
    expect(treffer[2]!.strength).toBe(0)
  })

  it('trennt Entitätstypen mit gleicher ID', () => {
    const treffer = vektorTrefferAuswaehlen(
      [kandidat('x', 0.8), kandidat('x', 0.79, { entityType: 'reihe' })],
      GEMMA,
      50,
    )
    expect(treffer.map((t) => t.entityType)).toEqual(['material', 'reihe'])
  })
})
