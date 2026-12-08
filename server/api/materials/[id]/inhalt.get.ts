import { eq } from 'drizzle-orm'
import { useDatabase } from '../../../database/client'
import { materials } from '../../../database/schema'
import { listLehrwerkInhalt } from '../../../repositories/material.repository'
import { requireUser } from '../../../utils/auth'
import { notFound } from '../../../utils/errors'
import { parseOrThrow, uuidSchema } from '../../../utils/validation'

/** Zugeordnete Materialien eines Lehrwerks (eingehendes `gehoert_zu`). */
export default defineEventHandler(async (event) => {
  await requireUser(event)
  const id = parseOrThrow(uuidSchema, getRouterParam(event, 'id'))

  // Nur prüfen, ob es das Material gibt – die volle Detailabfrage wäre hier verschenkt.
  const [vorhanden] = await useDatabase()
    .select({ id: materials.id })
    .from(materials)
    .where(eq(materials.id, id))
    .limit(1)
  if (!vorhanden) throw notFound('Das Material')

  return { items: await listLehrwerkInhalt(id) }
})
