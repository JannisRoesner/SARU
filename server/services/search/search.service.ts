import { embeddingIndexKey, embeddingQueryInput, resolveEmbeddingModel } from '#shared/utils/embeddings'
import { sql } from 'drizzle-orm'
import { queryRows, useDatabase, type Database } from '../../database/client'
import { EMBEDDING_DIMENSIONS } from '../../database/schema'
import { createLogger } from '../../utils/logger'
import { createEmbeddings } from '../ai/client'
import { aiVerbindung, getAiSettings, type AiSettings } from '../settings.service'
import type { IndexEntityType } from './indexer'
import {
  MAX_NUR_VEKTOR_TREFFER,
  vektorSchwelleFuer,
  vektorTrefferAuswaehlen,
  type VektorKandidat,
  type VektorTreffer,
} from './vektor-schwelle'

const log = createLogger('search')

export interface SearchHit {
  entityType: IndexEntityType
  entityId: string
  title: string
  /** Hervorgehobener Textausschnitt mit <mark>-Auszeichnung. */
  snippet: string | null
  sourceLabel: string | null
  score: number
  /** Woher der Treffer stammt – für die Anzeige „auch im Dokumenttext gefunden“. */
  matchedIn: ('titel' | 'metadaten' | 'inhalt' | 'bild')[]
  usedVectorSearch: boolean
}

export interface SearchOptions {
  entityTypes?: IndexEntityType[]
  /** Wie viele Treffer höchstens geliefert werden. */
  limit?: number
  /** Semantische Suche überspringen (z. B. für Autovervollständigung). */
  skipVector?: boolean
  /**
   * Textausschnitt und Fundstellen (`snippet`, `matchedIn`) berechnen. Kostet je Treffer
   * spürbar Zeit; wer nur die Reihenfolge braucht (Materialliste), schaltet es ab.
   */
  details?: boolean
}

export interface SearchOutcome {
  hits: SearchHit[]
  /** Nach Typ gruppierte IDs in Relevanzreihenfolge. */
  idsByType: Record<IndexEntityType, string[]>
  vectorSearchUsed: boolean
  totalCandidates: number
}

const EMPTY_OUTCOME: SearchOutcome = {
  hits: [],
  idsByType: { material: [], unterrichtsstunde: [], reihe: [], abbildung: [] },
  vectorSearchUsed: false,
  totalCandidates: 0,
}

/** Gewichte der drei Rangfolgen in der Reciprocal-Rank-Fusion. */
const WEIGHTS = { fts: 1, trigram: 0.5, vector: 0.9 }
/** Dämpfungskonstante der RRF – üblich ist 60. */
const RRF_K = 60
/**
 * Zusätzliches Gewicht für Vektortreffer, die deutlich über der Relevanzgrenze liegen
 * (siehe `vektor-schwelle.ts`). Der beste Vektortreffer zählt so bis zu dreifach,
 * damit klar passende Inhalte nicht hinter bloßen Wortübereinstimmungen landen.
 */
const VECTOR_BOOST = 2
/** Ab dieser Trigramm-Ähnlichkeit (ganzer Titel) zählt ein Titel als Tippfehler-Treffer. */
const TRIGRAM_SCHWELLE = 0.15
/**
 * Ab dieser Wort-Ähnlichkeit zählt ein Titel, in dem ein Wort der Anfrage ähnelt –
 * „Mitoze“ in „2.8 Ein Modellversuch erklärt die Mitose“. Die Ähnlichkeit zum ganzen
 * Titel ist bei langen Titeln zu klein. Gemessen: Unsinns- und themenfremde Anfragen
 * treffen bei 0,5 keinen einzigen Titel. Nur für kurze Anfragen – bei Sätzen findet
 * die Wort-Ähnlichkeit nichts, kostet aber ~25 ms.
 */
const WORT_TRIGRAM_SCHWELLE = 0.5
const WORT_TRIGRAM_MAX_WOERTER = 2
/**
 * So viele Abschnitte holt die Nächste-Nachbarn-Suche über den HNSW-Index, bevor
 * nach Einträgen gruppiert wird. Lange Dokumente belegen viele Plätze mit eigenen
 * Abschnitten, daher mindestens 200. Mehr als 400 bringt nach der Relevanzschwelle
 * kaum zusätzliche Treffer; ab ~1.000 weicht der Planer zudem auf einen Seq-Scan aus.
 */
const VEKTOR_KANDIDATEN = { min: 200, max: 400, jeTreffer: 2 }
/**
 * Suchbreite im HNSW-Graphen. Gemessen: Bei vielen fast gleichen Vektoren (Kopien,
 * Varianten) fanden 80 nur 7 der 10 nächsten Einträge, 400 alle zehn – für ~3 ms.
 */
const HNSW_EF_SEARCH = 400

/** Kleiner Zwischenspeicher für Anfragevektoren, damit Tippen nicht jedes Mal kostet. */
const embeddingCache = new Map<string, Promise<{ vector: number[]; model: string } | null>>()
const EMBEDDING_CACHE_MAX = 200

function embedQuery(
  settings: AiSettings,
  query: string,
): Promise<{ vector: number[]; model: string } | null> {
  if (!settings.enabled || !settings.embeddingsEnabled || !settings.embeddingModel) {
    return Promise.resolve(null)
  }

  const verbindung = aiVerbindung(settings, 'embedding')
  const modelName = resolveEmbeddingModel(verbindung.provider, settings.embeddingModel)
  // Muss zur Kennung passen, unter der der Indexer die Vektoren speichert.
  const model = embeddingIndexKey(modelName)
  // Der Server gehört zum Schlüssel: Gleichnamige Modelle zweier Server liefern verschiedene Vektoren.
  const key = `${verbindung.provider}|${verbindung.baseUrl}|${model}:${query}`
  const cached = embeddingCache.get(key)
  if (cached) return cached

  // Die laufende Anfrage selbst wird gemerkt: Parallele Suchen (Treffer + Bilder)
  // teilen sich so einen einzigen Aufruf des Embedding-Servers.
  const entry = (async () => {
    try {
      const [vector] = await createEmbeddings(
        settings,
        [embeddingQueryInput(modelName, query)],
        EMBEDDING_DIMENSIONS,
      )
      return vector ? { vector, model } : null
    } catch (error) {
      // Die lexikalische Suche funktioniert weiter – Semantik ist nur eine Zutat.
      log.warn('Anfragevektor konnte nicht erzeugt werden, Suche läuft ohne Semantik weiter', error)
      return null
    }
  })()
  if (embeddingCache.size >= EMBEDDING_CACHE_MAX) {
    embeddingCache.delete(embeddingCache.keys().next().value as string)
  }
  embeddingCache.set(key, entry)
  // Fehlschläge nicht merken – beim nächsten Tastendruck erneut versuchen.
  void entry.then((result) => {
    if (!result && embeddingCache.get(key) === entry) embeddingCache.delete(key)
  })
  return entry
}

/**
 * Ob pgvector den iterativen Index-Scan kennt (ab 0.8). Ohne ihn liefert der
 * HNSW-Index bei Filtern (Typ, Modell) unter Umständen zu wenige Nachbarn.
 * Das Laden des Typs `vector` lädt die Bibliothek und damit ihre Einstellungen.
 */
let iterativerScan: Promise<boolean> | undefined
function unterstuetztIterativenScan(db: Database): Promise<boolean> {
  iterativerScan ??= queryRows<{ wert: string | null }>(
    db,
    sql`select current_setting('hnsw.iterative_scan', true) as wert from (select '[1]'::vector) as geladen`,
  )
    .then((rows) => rows[0]?.wert != null)
    .catch(() => false)
  return iterativerScan
}

interface RawHit {
  entityType: IndexEntityType
  entityId: string
  title: string
  snippet: string | null
  sourceLabel: string | null
  score: number
  ftsRank: number | null
  trigramRank: number | null
  vectorRank: number | null
  titleMatch: boolean
  metaMatch: boolean
  contentMatch: boolean
  imageMatch: boolean
}

export async function search(
  query: string,
  options: SearchOptions = {},
  db: Database = useDatabase(),
): Promise<SearchOutcome> {
  const trimmed = query.trim()
  if (!trimmed) return EMPTY_OUTCOME

  const limit = Math.min(500, Math.max(1, options.limit ?? 200))
  const details = options.details ?? true
  const types = options.entityTypes?.length
    ? options.entityTypes
    : (['material', 'unterrichtsstunde', 'reihe', 'abbildung'] as IndexEntityType[])

  const settings = await getAiSettings()
  const queryEmbedding = options.skipVector ? null : await embedQuery(settings, trimmed)
  const queryVector = queryEmbedding?.vector ?? null
  const vectorModel = queryEmbedding?.model ?? null
  // Ohne Anfragevektor (Modell nicht erreichbar, Autovervollständigung) bleibt
  // die Volltextsuche auch im reinen Vektormodus aktiv, damit die Suche nie leer läuft.
  const lexical = !(settings.vectorOnlySearch && queryVector)
  const iterativ = queryVector ? await unterstuetztIterativenScan(db) : false

  // Werte direkt als Parameter statt über eine CTE: Nur so sieht der Planer die
  // Anfrage und schätzt Treffermengen (und damit die Indexwahl) richtig.
  const typeArray = sql`array[${sql.join(
    types.map((type) => sql`${type}`),
    sql`, `,
  )}]::search_entity_type[]`
  const tsq = sql`websearch_to_tsquery('german', ${trimmed})`
  const wortAehnlichkeit = trimmed.split(/\s+/).length <= WORT_TRIGRAM_MAX_WOERTER
  const trigramScore = wortAehnlichkeit
    ? sql`greatest(similarity(d.title, ${trimmed}), word_similarity(${trimmed}, d.title))`
    : sql`similarity(d.title, ${trimmed})`
  const trigramTreffer = wortAehnlichkeit
    ? sql`(d.title % ${trimmed} or ${trimmed} <% d.title)`
    : sql`d.title % ${trimmed}`

  const rows = await db.transaction(async (tx) => {
    // SET LOCAL gilt nur in dieser Transaktion und leakt nicht in den Verbindungspool.
    await tx.execute(
      sql`select set_config('pg_trgm.similarity_threshold', ${String(TRIGRAM_SCHWELLE)}, true),
        set_config('pg_trgm.word_similarity_threshold', ${String(WORT_TRIGRAM_SCHWELLE)}, true)`,
    )

    let vektorTreffer: VektorTreffer[] = []
    if (queryVector && vectorModel) {
      const kandidaten = Math.min(
        VEKTOR_KANDIDATEN.max,
        Math.max(VEKTOR_KANDIDATEN.min, limit * VEKTOR_KANDIDATEN.jeTreffer),
      )
      // ef_search ≥ Kandidatenzahl, sonst liefert der Index weniger Nachbarn als verlangt.
      const ef = String(Math.max(kandidaten, HNSW_EF_SEARCH))
      await tx.execute(
        iterativ
          ? sql`select set_config('hnsw.ef_search', ${ef}, true),
              set_config('hnsw.iterative_scan', 'relaxed_order', true)`
          : sql`select set_config('hnsw.ef_search', ${ef}, true)`,
      )
      const vectorLiteral = `[${queryVector.join(',')}]`
      // Erst die nächsten Abschnitte über den HNSW-Index holen, dann gruppieren –
      // gruppiert man vorher, muss PostgreSQL jeden Vektor der Tabelle lesen.
      const nachbarn = await queryRows<VektorKandidat>(
        tx,
        sql`select d.id, d.entity_type as "entityType", d.entity_id as "entityId",
            d.image_source is not null as bild,
            1 - (d.embedding <=> ${vectorLiteral}::vector) as score
          from search_documents d
          -- Vektoren verschiedener Modelle sind nicht vergleichbar.
          where d.embedding_model = ${vectorModel} and d.entity_type = any(${typeArray})
          order by d.embedding <=> ${vectorLiteral}::vector
          limit ${kandidaten}`,
      )
      vektorTreffer = vektorTrefferAuswaehlen(
        nachbarn.map((row) => ({ ...row, score: Number(row.score) })),
        vektorSchwelleFuer(vectorModel),
        limit,
      )
    }

    const vektorJson = JSON.stringify(
      vektorTreffer.map((t) => ({
        entity_type: t.entityType,
        entity_id: t.entityId,
        best_document: t.bestDocument,
        score: t.score,
        strength: t.strength,
      })),
    )

    return queryRows<RawHit>(
      tx,
      sql`
      with
      -- 1. Lexikalische Volltextsuche mit deutscher Stammformreduktion.
      --    Der Rang wird je Abschnitt nur einmal berechnet (bei häufigen Wörtern teuer).
      fts as (
        select entity_type, entity_id, best_document, score from (
          select distinct on (d.entity_type, d.entity_id)
            d.entity_type, d.entity_id, d.id as best_document,
            ts_rank_cd(d.tsv, ${tsq}) as score
          from search_documents d
          where ${lexical}::boolean and d.entity_type = any(${typeArray}) and d.tsv @@ ${tsq}
            -- Seitenbilder tragen nur Titel und Metadaten von Abschnitt 0 – doppelt zählen bringt nichts.
            and d.image_source is null
          order by d.entity_type, d.entity_id, score desc
        ) as je_eintrag
        order by score desc
        limit ${limit}
      ),
      -- 2. Trigramm-Ähnlichkeit auf dem Titel fängt Tippfehler und Wortteile ab – zum ganzen
      --    Titel (%) oder zu einem Wort darin (<%). Abschnitt 0 gibt es je Eintrag genau
      --    einmal; beide Operatoren nutzen den Teilindex.
      trigram as (
        select d.entity_type, d.entity_id, d.id as best_document, ${trigramScore} as score
        from search_documents d
        where ${lexical}::boolean and d.entity_type = any(${typeArray}) and d.chunk_index = 0
          and ${trigramTreffer}
        order by score desc
        limit ${limit}
      ),
      -- 3. Semantische Nachbarschaft – bereits gefiltert und gruppiert (siehe oben).
      vector as (
        select v.entity_type::search_entity_type as entity_type, v.entity_id, v.best_document,
          v.score, v.strength
        from jsonb_to_recordset(${vektorJson}::jsonb)
          as v(entity_type text, entity_id uuid, best_document uuid, score float8, strength float8)
      ),
      ranked as (
        select entity_type, entity_id, best_document,
          rank() over (partition by entity_type order by score desc) as position,
          'fts' as source, 0::float8 as strength
        from fts
        union all
        select entity_type, entity_id, best_document,
          rank() over (partition by entity_type order by score desc), 'trigram', 0::float8
        from trigram
        union all
        select entity_type, entity_id, best_document,
          rank() over (partition by entity_type order by score desc), 'vector', strength
        from vector
      ),
      fused as (
        select entity_type, entity_id,
          sum(
            case source
              when 'fts' then ${WEIGHTS.fts}::float8
              when 'trigram' then ${WEIGHTS.trigram}::float8
              else ${WEIGHTS.vector}::float8 * (1 + ${VECTOR_BOOST}::float8 * strength)
            end / (${RRF_K}::float8 + position)
          ) as score,
          min(case when source = 'fts' then position end) as fts_rank,
          min(case when source = 'trigram' then position end) as trigram_rank,
          min(case when source = 'vector' then position end) as vector_rank,
          (array_agg(best_document order by
            case source when 'fts' then 0 when 'vector' then 1 else 2 end))[1] as best_document
        from ranked
        group by entity_type, entity_id
      ),
      -- Treffer, die nur die Vektorsuche kennt, sind begrenzt (siehe MAX_NUR_VEKTOR_TREFFER).
      begrenzt as (
        select f.*,
          case when fts_rank is null and trigram_rank is null then
            row_number() over (partition by fts_rank is null and trigram_rank is null order by score desc)
          end as nur_vektor_platz
        from fused f
      ),
      auswahl as (
        select * from begrenzt
        where nur_vektor_platz is null or nur_vektor_platz <= ${MAX_NUR_VEKTOR_TREFFER}
        order by score desc
        limit ${limit}
      )
      select
        f.entity_type as "entityType",
        f.entity_id as "entityId",
        d.title,
        f.score::float8 as score,
        f.fts_rank::int as "ftsRank",
        f.trigram_rank::int as "trigramRank",
        f.vector_rank::int as "vectorRank",
        d.source_label as "sourceLabel",
        ${
          details
            ? sql`
        -- Ein Seitenbild hat keinen eigenen Text, der Metadatenauszug wäre irreführend.
        case when d.image_source is null then
          nullif(ts_headline('german', coalesce(nullif(d.content, ''), d.meta_text), ${tsq},
            'StartSel=<mark>, StopSel=</mark>, MaxFragments=2, MaxWords=28, MinWords=8, FragmentDelimiter=" … "'
          ), '')
        end as snippet,
        -- Gewichte im Suchvektor: A = Titel, B = Metadaten, C = Text. Spart das erneute Zerlegen.
        ts_filter(d.tsv, '{a}') @@ ${tsq} as "titleMatch",
        ts_filter(d.tsv, '{b}') @@ ${tsq} as "metaMatch",
        ts_filter(d.tsv, '{c}') @@ ${tsq} as "contentMatch",`
            : sql`
        null::text as snippet,
        false as "titleMatch",
        false as "metaMatch",
        false as "contentMatch",`
        }
        d.image_source is not null as "imageMatch"
      from auswahl f
      join search_documents d on d.id = f.best_document
      order by f.score desc`,
    )
  })

  const hits: SearchHit[] = rows.map((row) => {
    const matchedIn: SearchHit['matchedIn'] = []
    if (row.titleMatch || row.trigramRank !== null) matchedIn.push('titel')
    if (row.metaMatch) matchedIn.push('metadaten')
    if (row.contentMatch) matchedIn.push('inhalt')
    if (row.imageMatch) matchedIn.push('bild')

    return {
      entityType: row.entityType,
      entityId: row.entityId,
      title: row.title,
      snippet: row.snippet,
      sourceLabel: row.sourceLabel,
      score: Number(row.score),
      matchedIn,
      usedVectorSearch: row.vectorRank !== null,
    }
  })

  const idsByType: Record<IndexEntityType, string[]> = {
    material: [],
    unterrichtsstunde: [],
    reihe: [],
    abbildung: [],
  }
  for (const hit of hits) idsByType[hit.entityType].push(hit.entityId)

  return {
    hits,
    idsByType,
    vectorSearchUsed: queryVector !== null && hits.some((hit) => hit.usedVectorSearch),
    totalCandidates: hits.length,
  }
}

export interface Suggestion {
  value: string
  kind: 'material' | 'unterrichtsstunde' | 'reihe' | 'schlagwort' | 'thema' | 'fach' | 'verlauf'
  entityId?: string
  count?: number
}

/**
 * Vorschläge für die Suchleiste: Titel, Schlagwörter, Themen, Fächer und die
 * eigene Suchhistorie. Bewusst rein lexikalisch, damit die Antwort schnell ist.
 */
export async function suggest(
  prefix: string,
  userId: string,
  limit = 10,
  db: Database = useDatabase(),
): Promise<Suggestion[]> {
  const trimmed = prefix.trim()
  if (trimmed.length < 2) return []
  const pattern = `%${trimmed}%`

  const rows = await queryRows<Suggestion>(db, 
    sql`
    (select h.query as value, 'verlauf' as kind, null::uuid as "entityId", null::int as count
      from search_history h
      where h.user_id = ${userId}::uuid and h.query ilike ${pattern}
      group by h.query order by max(h.created_at) desc limit 3)
    union all
    (select m.title, 'material', m.id, null::int from materials m
      where m.is_archived = false and m.title ilike ${pattern}
      order by similarity(m.title, ${trimmed}) desc limit ${limit})
    union all
    (select l.title, 'unterrichtsstunde', l.id, null::int from lessons l
      where l.title ilike ${pattern}
      order by similarity(l.title, ${trimmed}) desc limit 5)
    union all
    (select r.title, 'reihe', r.id, null::int from series r
      where r.title ilike ${pattern}
      order by similarity(r.title, ${trimmed}) desc limit 5)
    union all
    (select t.name, 'schlagwort', t.id,
      (select count(*)::int from material_tags mt where mt.tag_id = t.id)
      from tags t where t.name ilike ${pattern} limit 5)
    union all
    (select t.name, 'thema', t.id,
      (select count(*)::int from material_topics mt where mt.topic_id = t.id)
      from topics t where t.name ilike ${pattern} limit 5)
    union all
    (select s.name, 'fach', s.id,
      (select count(*)::int from material_subjects ms where ms.subject_id = s.id)
      from subjects s where s.name ilike ${pattern} limit 5)`,
  )

  // Doppelte Beschriftungen entfernen, Verlauf und Titel bevorzugen.
  const seen = new Set<string>()
  const result: Suggestion[] = []
  for (const row of rows as unknown as Suggestion[]) {
    const key = `${row.kind}:${row.value.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(row)
  }
  return result.slice(0, 15)
}

export async function recordSearch(
  userId: string,
  query: string,
  resultCount: number,
  db: Database = useDatabase(),
): Promise<void> {
  const trimmed = query.trim()
  if (trimmed.length < 2) return

  await db.execute(
    sql`insert into search_history (user_id, query, result_count)
      values (${userId}::uuid, ${trimmed}, ${resultCount})`,
  )
}
