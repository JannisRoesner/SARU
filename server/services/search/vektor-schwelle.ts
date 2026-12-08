import type { IndexEntityType } from './indexer'

/**
 * Ab wann ein Vektortreffer als relevant gilt.
 *
 * Die Kosinus-Ähnlichkeit hat je Modell eine eigene Skala: Bei EmbeddingGemma liegt
 * selbst Unsinn („asdfgh“) bei 0,6–0,7, passende Treffer bei 0,7–0,85. Ohne Schwelle
 * liefert die Vektorsuche deshalb zu jeder Anfrage hunderte „Treffer“.
 *
 * Ein Treffer zählt, wenn er beide Bedingungen erfüllt:
 * - mindestens `minText` (Textabschnitte) bzw. `minBild` (Seitenbilder) und
 * - höchstens `maxAbstand` unter dem besten Treffer derselben Art.
 * Der Abstand schneidet bei klaren Anfragen den langen, schwachen Schwanz ab;
 * die absolute Grenze verhindert, dass bei Unsinn der „beste“ Rauschtreffer zählt.
 *
 * Werte für `embeddinggemma-2` empirisch bestimmt (Dezember 2026, ~8.000 echte
 * Abschnitte aus Biologie/Chemie, 29 Fachanfragen inkl. Synonymen, Tippfehlern und
 * Umschreibungen gegen 24 Unsinns- und themenfremde Anfragen):
 * - 0,70 / 0,08: 1 von 12 Unsinnsanfragen mit genau einem Treffer, 0 von 12
 *   themenfremden; Fachanfragen behalten im Mittel ~40 Treffer bei ~75 % Präzision.
 * - 0,68 ließe 3 von 12 Unsinnsanfragen durch, 0,72 halbiert die Treffer echter Anfragen.
 * Seitenbilder liegen auf einer niedrigeren Skala (passende Seite ~0,61–0,78 statt
 * ~0,75–0,84 beim Text) und haben deshalb eine eigene, nur grob gemessene Grenze.
 *
 * Zum Nachjustieren genügt es, die Zahlen hier zu ändern. Für Modelle ohne Eintrag
 * gibt es keine Schwelle (deren Skala ist nicht vermessen) – dort begrenzt nur
 * {@link MAX_NUR_VEKTOR_TREFFER} die Treffermenge.
 */
export interface VektorSchwelle {
  minText: number
  minBild: number
  maxAbstand: number
}

export const VEKTOR_SCHWELLEN: { muster: RegExp; schwelle: VektorSchwelle }[] = [
  { muster: /embeddinggemma/i, schwelle: { minText: 0.7, minBild: 0.65, maxAbstand: 0.08 } },
]

/**
 * Höchstens so viele Treffer, die nur die Vektorsuche gefunden hat (weder Volltext
 * noch Titel-Trigramm). Gilt zusätzlich zur Schwelle und für alle Modelle.
 */
export const MAX_NUR_VEKTOR_TREFFER = 100

export function vektorSchwelleFuer(modell: string | null): VektorSchwelle | null {
  if (!modell) return null
  return VEKTOR_SCHWELLEN.find((eintrag) => eintrag.muster.test(modell))?.schwelle ?? null
}

/** Ein Abschnitt aus der Nächste-Nachbarn-Suche. */
export interface VektorKandidat {
  id: string
  entityType: IndexEntityType
  entityId: string
  /** Abschnitt ist ein Seitenbild. */
  bild: boolean
  /** Kosinus-Ähnlichkeit (1 = gleiche Richtung). */
  score: number
}

/** Ein Eintrag (Material, Stunde …) mit seinem ähnlichsten Abschnitt. */
export interface VektorTreffer {
  entityType: IndexEntityType
  entityId: string
  bestDocument: string
  score: number
  /**
   * Wie deutlich der Treffer über der Relevanzgrenze liegt (0 … 1, quadriert),
   * damit nur wirklich starke Treffer in der Rangfusion nennenswert profitieren.
   */
  strength: number
}

/**
 * Wählt aus den nächsten Nachbarn die relevanten Einträge aus: Schwelle anwenden,
 * je Eintrag den ähnlichsten Abschnitt behalten, nach Ähnlichkeit sortieren.
 */
export function vektorTrefferAuswaehlen(
  kandidaten: VektorKandidat[],
  schwelle: VektorSchwelle | null,
  limit: number,
): VektorTreffer[] {
  const gueltig = kandidaten.filter((k) => Number.isFinite(k.score))
  const bester = (bild: boolean) =>
    Math.max(-Infinity, ...gueltig.filter((k) => k.bild === bild).map((k) => k.score))
  const grenzen = schwelle
    ? {
        text: Math.max(schwelle.minText, bester(false) - schwelle.maxAbstand),
        bild: Math.max(schwelle.minBild, bester(true) - schwelle.maxAbstand),
      }
    : null

  const jeEintrag = new Map<string, VektorKandidat>()
  for (const kandidat of gueltig) {
    // Kleine Toleranz gegen Rundungsfehler (0,8 − 0,08 ergibt 0,7200000000000001).
    if (grenzen && kandidat.score < (kandidat.bild ? grenzen.bild : grenzen.text) - 1e-9) continue
    const key = `${kandidat.entityType}:${kandidat.entityId}`
    const bisher = jeEintrag.get(key)
    if (!bisher || kandidat.score > bisher.score) jeEintrag.set(key, kandidat)
  }

  const auswahl = [...jeEintrag.values()].sort((a, b) => b.score - a.score).slice(0, limit)

  // Bezugspunkt für die Stärke: mit Schwelle die Relevanzgrenze, ohne den Durchschnitt
  // der Kandidaten je Typ (wie früher).
  const bezug = new Map<string, { unten: number; oben: number }>()
  for (const treffer of auswahl) {
    const gruppe = grenzen ? (treffer.bild ? 'bild' : 'text') : treffer.entityType
    if (bezug.has(gruppe)) continue
    const mitglieder = auswahl.filter((t) =>
      grenzen ? t.bild === treffer.bild : t.entityType === treffer.entityType,
    )
    const oben = Math.max(...mitglieder.map((t) => t.score))
    const unten = grenzen
      ? treffer.bild
        ? grenzen.bild
        : grenzen.text
      : mitglieder.reduce((summe, t) => summe + t.score, 0) / mitglieder.length
    bezug.set(gruppe, { unten, oben })
  }

  return auswahl.map((treffer) => {
    const { unten, oben } = bezug.get(grenzen ? (treffer.bild ? 'bild' : 'text') : treffer.entityType)!
    const anteil = oben > unten ? Math.max(0, (treffer.score - unten) / (oben - unten)) : 0
    return {
      entityType: treffer.entityType,
      entityId: treffer.entityId,
      bestDocument: treffer.id,
      score: treffer.score,
      strength: anteil ** 2,
    }
  })
}
