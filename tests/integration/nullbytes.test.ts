import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { closeConnections, resetDatabase } from './helpers'

const { getSqlClient, useDatabase, schema } = await import('../../server/database/client')

beforeEach(async () => {
  await resetDatabase()
})

afterAll(async () => {
  await closeConnections()
})

describe('Nullbyte-Schutz der Datenbankverbindung', () => {
  it('speichert Text, Text-Arrays und jsonb mit U+0000 ohne Fehler', async () => {
    const db = useDatabase()
    const [material] = await db
      .insert(schema.materials)
      .values({
        title: 'Chemie\u0000-Material',
        description: 'Extrahierter\u0000 PDF-Text',
        learningObjectives: ['Ziel\u0000 1'],
        aiMeta: { quelle: 'PDF\u0000-Metadaten', liste: ['a\u0000b'] } as never,
      })
      .returning()

    const [gelesen] = await db
      .select()
      .from(schema.materials)
      .where(eq(schema.materials.id, material!.id))

    expect(gelesen!.title).toBe('Chemie-Material')
    expect(gelesen!.description).toBe('Extrahierter PDF-Text')
    expect(gelesen!.learningObjectives).toEqual(['Ziel 1'])
    expect(gelesen!.aiMeta).toEqual({ quelle: 'PDF-Metadaten', liste: ['ab'] })
  })

  it('schützt auch handgeschriebene Abfragen über den SQL-Client', async () => {
    const sql = getSqlClient()
    const [zeile] = await sql<{ wert: string }[]>`select ${'a\u0000b'}::text as wert`
    expect(zeile!.wert).toBe('ab')

    const [feld] = await sql<{ werte: string[] }[]>`select ${sql.array(['x\u0000y', 'z'])}::text[] as werte`
    expect(feld!.werte).toEqual(['xy', 'z'])

    const [json] = await sql<{ wert: unknown }[]>`select ${JSON.stringify({ a: 'b\u0000c' })}::jsonb as wert`
    expect(json!.wert).toEqual({ a: 'bc' })
  })
})
