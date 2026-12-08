import { listSubjects } from '../../services/taxonomy.service'
import { requireUser } from '../../utils/auth'

/** Nur die Fächer – deutlich kleiner als der Sammelabruf unter `/api/taxonomy`. */
export default defineEventHandler(async (event) => {
  await requireUser(event)
  return listSubjects()
})
