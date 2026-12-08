import { recordSearch } from '../../services/search/search.service'
import { requireUser } from '../../utils/auth'
import { searchHistorySchema } from '../../utils/schemas'
import { readZodBody } from '../../utils/validation'

/**
 * Merkt eine abgeschickte bzw. gewählte Suche im Verlauf. Die Live-Suche selbst
 * schreibt nichts, damit keine Wortanfänge („Mit“, „Mito“ …) im Verlauf landen.
 */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const { q, anzahl } = await readZodBody(event, searchHistorySchema)
  await recordSearch(user.id, q, anzahl)
  setResponseStatus(event, 204)
  return null
})
