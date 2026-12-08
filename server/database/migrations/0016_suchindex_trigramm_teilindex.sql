-- Die Tippfehlersuche vergleicht nur Titel von Abschnitt 0 (je Eintrag genau einer).
-- Ein Teilindex darauf ist ein Bruchteil so groß wie der bisherige über alle Abschnitte
-- und wird vom Operator % (pg_trgm.similarity_threshold) direkt genutzt.
DROP INDEX IF EXISTS "search_documents_title_trgm_idx";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "search_documents_title_trgm_idx" ON "search_documents" USING gin ("title" gin_trgm_ops) WHERE "chunk_index" = 0;
