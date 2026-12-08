import type { SQL } from 'drizzle-orm'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'
import { entferneJsonNullbytes, entferneNullbytes } from '../utils/nullbytes'

export type Database = PostgresJsDatabase<typeof schema>

let sqlClient: postgres.Sql | undefined
let dbInstance: Database | undefined

export function getConnectionString(): string {
  const url = process.env.DATABASE_URL ?? process.env.NUXT_DATABASE_URL
  if (!url) {
    throw new Error(
      'DATABASE_URL ist nicht gesetzt. Bitte die Verbindungszeichenfolge zur PostgreSQL-Datenbank konfigurieren.',
    )
  }
  return url
}

export function getSqlClient(): postgres.Sql {
  if (!sqlClient) {
    sqlClient = postgres(getConnectionString(), {
      max: Number(process.env.DATABASE_POOL_MAX ?? 10),
      idle_timeout: 30,
      connect_timeout: 15,
      onnotice: () => {},
      transform: { undefined: null },
    })
    installiereNullbyteSchutz(sqlClient)
  }
  return sqlClient
}

export function useDatabase(): Database {
  if (!dbInstance) {
    dbInstance = drizzle(getSqlClient(), { schema, casing: 'snake_case' })
  }
  return dbInstance
}

/**
 * Text-OIDs: text, varchar, bpchar, name, unbekannt (Literal ohne Typ)
 * sowie die Array-Varianten text[], varchar[], bpchar[], name[].
 */
const TEXT_OIDS = [25, 1043, 1042, 19, 0, 1009, 1015, 1014, 1003]
/** JSON-OIDs: json, jsonb. */
const JSON_OIDS = [114, 3802]
type Serializer = (value: unknown) => unknown

/**
 * Entfernt U+0000 aus allen Text- und JSON-Parametern, bevor sie an PostgreSQL gehen.
 * Postgres lehnt das Zeichen in `text` und `jsonb` grundsätzlich ab; so scheitert kein
 * Speichern (Volltext, Titel, Metadaten, KI-Ergebnisse) mehr an einzelnen Nullbytes,
 * gleich über welchen Weg der Wert kommt.
 *
 * Die Serialisierer werden als Accessor hinterlegt: Auch später gesetzte Serialisierer
 * (Drizzle ersetzt die JSON-Serialisierer, postgres.js registriert Array-Typen beim
 * Verbinden) werden so automatisch mit dem Schutz umhüllt.
 */
export function installiereNullbyteSchutz(client: postgres.Sql): void {
  const serializers = client.options.serializers as unknown as Record<number, Serializer>
  const schuetze = (oids: number[], bereinige: (text: string) => string) => {
    for (const oid of oids) {
      let aktuell: Serializer | undefined = serializers[oid]
      const geschuetzt: Serializer = (value) => {
        const serialisiert = aktuell ? aktuell(value) : '' + value
        return typeof serialisiert === 'string' ? bereinige(serialisiert) : serialisiert
      }
      Object.defineProperty(serializers, oid, {
        configurable: true,
        enumerable: true,
        get: () => geschuetzt,
        set: (neu: Serializer | undefined) => {
          aktuell = neu
        },
      })
    }
  }
  schuetze(TEXT_OIDS, entferneNullbytes)
  schuetze(JSON_OIDS, entferneJsonNullbytes)
}

/**
 * Führt eine handgeschriebene Abfrage aus und gibt die Zeilen typisiert zurück.
 *
 * Drizzles `execute` verlangt als Typparameter einen Typ mit Index-Signatur.
 * Unsere Zeilentypen sind bewusst als Interfaces beschrieben, damit sie in der
 * Oberfläche gut lesbar sind – diese Hilfsfunktion kapselt die nötige Umwandlung
 * an einer Stelle, statt sie über die Repositories zu verteilen.
 */
export async function queryRows<T>(db: Pick<Database, 'execute'>, query: SQL): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[]
}

export async function closeDatabase(): Promise<void> {
  if (sqlClient) {
    await sqlClient.end({ timeout: 5 })
    sqlClient = undefined
    dbInstance = undefined
  }
}

/**
 * Legt die benötigten PostgreSQL-Erweiterungen an.
 * Muss vor den Migrationen laufen, da Indizes darauf aufbauen.
 */
export async function ensureExtensions(sql: postgres.Sql = getSqlClient()): Promise<void> {
  await sql.unsafe('CREATE EXTENSION IF NOT EXISTS vector')
  await sql.unsafe('CREATE EXTENSION IF NOT EXISTS pg_trgm')
  await sql.unsafe('CREATE EXTENSION IF NOT EXISTS unaccent')
}

export { schema }
