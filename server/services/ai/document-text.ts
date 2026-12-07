import { writeFile, readFile } from 'node:fs/promises'
import { PDFDocument } from 'pdf-lib'
import { oeffentlicheFehlermeldung } from '#shared/utils/public-error'
import { createLogger } from '../../utils/logger'
import { entferneNullbytes } from '../../utils/nullbytes'
import {
  extractText,
  extractTextFromStorage,
  type ExtractionResult,
} from '../extraction.service'
import { extensionOf, resolveStoragePath } from '../storage.service'
import { aiSettingsFuerRolle, type AiSettings } from '../settings.service'
import { chatCompletion, supportsNativePdf, type ChatPart } from './client'
import { rasterizePdf } from './rasterize'

const log = createLogger('ai:document-text')

/** Max. Seiten für Vision-OCR – Kosten/Latenz begrenzen. */
const MAX_OCR_PAGES = 200
const MAX_TEXT_LENGTH = 400_000

export type ExtractionMethod = 'text_layer' | 'vision' | 'none'

export interface EnsuredTextResult {
  status: ExtractionResult['status']
  text: string
  pageCount?: number
  /** Tatsächlich gelesene Seiten, wenn per maxPages begrenzt. */
  pagesUsed?: number
  error?: string
  /** Woher der Text stammt – Vision nur, wenn die Textebene leer war. */
  method: ExtractionMethod
}

export interface EnsureExtractedTextOptions {
  /** Nur die ersten N Seiten für Text/Vision (Metadaten-Vorschau). */
  maxPages?: number
  /** Token-Deckel für Vision-OCR; ohne Angabe gilt der KI-Standard. */
  maxOutputTokens?: number
  /** Steuert, worauf die Vision-OCR achten soll. */
  ocrHint?: 'lehrwerk' | 'material'
}

export function visionExtractionAvailable(settings: AiSettings): boolean {
  if (!settings.enabled || !settings.useVision) return false
  return Boolean((settings.visionModel || settings.chatModel || '').trim())
}

/**
 * Extrahiert durchsuchbaren Text: zuerst Textebene, bei Scans einmalig Vision/OCR.
 * Ergebnis kann persistiert und von allen Folgeschritten wiederverwendet werden.
 */
export async function ensureExtractedText(
  buffer: Buffer,
  fileName: string,
  settings: AiSettings | null,
  options: EnsureExtractedTextOptions = {},
): Promise<EnsuredTextResult> {
  let work = buffer
  let totalPages: number | undefined
  const maxPages = options.maxPages && options.maxPages > 0 ? options.maxPages : undefined

  if (maxPages && extensionOf(fileName) === 'pdf') {
    try {
      const sliced = await slicePdfFront(buffer, maxPages)
      work = sliced.preview
      totalPages = sliced.pageCount
    } catch (error) {
      log.warn('PDF-Vorschau (erste Seiten) fehlgeschlagen – lese Original', { fileName, error })
    }
  }

  const layer = await extractText(work, fileName, { maxPages })
  const pageCount = totalPages ?? layer.pageCount
  const pagesUsed = maxPages && pageCount ? Math.min(maxPages, pageCount) : pageCount

  if (layer.text.trim()) {
    return {
      status: 'erfolgreich',
      text: layer.text,
      pageCount,
      pagesUsed,
      method: 'text_layer',
    }
  }

  const ext = extensionOf(fileName)
  if (ext !== 'pdf' || !settings || !visionExtractionAvailable(settings)) {
    return {
      status: layer.status,
      text: '',
      pageCount,
      pagesUsed,
      error: layer.error,
      method: 'none',
    }
  }

  try {
    const vision = await extractTextViaVision(
      work,
      fileName,
      settings,
      maxPages,
      options.maxOutputTokens,
      options.ocrHint,
    )
    if (vision.text.trim()) {
      return {
        status: 'erfolgreich',
        text: truncate(vision.text),
        pageCount: totalPages ?? vision.pageCount ?? layer.pageCount,
        pagesUsed: vision.pageCount ?? pagesUsed,
        method: 'vision',
      }
    }
    return {
      status: layer.status === 'fehlgeschlagen' ? 'fehlgeschlagen' : 'nicht_unterstuetzt',
      text: '',
      pageCount: totalPages ?? layer.pageCount ?? vision.pageCount,
      pagesUsed,
      error:
        vision.error ||
        layer.error ||
        'Das PDF enthält keine Textebene und die Vision-Extraktion lieferte keinen Text.',
      method: 'none',
    }
  } catch (error) {
    log.warn('Vision-Textextraktion fehlgeschlagen', { fileName, error })
    return {
      status: layer.status === 'fehlgeschlagen' ? 'fehlgeschlagen' : 'nicht_unterstuetzt',
      text: '',
      pageCount,
      pagesUsed,
      error: oeffentlicheFehlermeldung(
        error,
        'Die Vision-Textextraktion ist fehlgeschlagen.',
      ),
      method: 'none',
    }
  }
}

/** Wie `ensureExtractedText`, liest die Datei aus dem Speicher. */
export async function ensureExtractedTextFromStorage(
  storageKey: string,
  fileName: string,
  settings: AiSettings | null,
  options: EnsureExtractedTextOptions = {},
): Promise<EnsuredTextResult> {
  try {
    const buffer = await readFile(resolveStoragePath(storageKey))
    return await ensureExtractedText(buffer, fileName, settings, options)
  } catch (error) {
    log.warn('Textextraktion aus Speicher fehlgeschlagen', { storageKey, error })
    // Fallback ohne Vision, damit der Status konsistent bleibt.
    const fallback = await extractTextFromStorage(storageKey, fileName)
    return { ...fallback, method: fallback.text.trim() ? 'text_layer' : 'none' }
  }
}

/**
 * Speichert den bereits extrahierten Volltext neben der Staging-Datei,
 * damit Commit denselben Extrakt nutzen kann (kein zweites Vision/OCR).
 */
/** Speicherort des Textauszugs neben einer Staging-Datei. */
export function extractedTextSidecarKey(stagingPath: string): string {
  return `${stagingPath}.extracted.txt`
}

export async function storeExtractedTextSidecar(
  stagingPath: string,
  text: string,
): Promise<string> {
  const key = extractedTextSidecarKey(stagingPath)
  await writeFile(resolveStoragePath(key), text, { encoding: 'utf8', mode: 0o640 })
  return key
}

export async function readExtractedTextSidecar(
  extractedTextKey: string | null | undefined,
): Promise<string | null> {
  if (!extractedTextKey) return null
  try {
    const text = await readFile(resolveStoragePath(extractedTextKey), 'utf8')
    return text.trim() ? text : null
  } catch {
    return null
  }
}

async function slicePdfFront(
  buffer: Buffer,
  maxPages: number,
): Promise<{ preview: Buffer; pageCount: number }> {
  const src = await PDFDocument.load(buffer, { ignoreEncryption: true })
  const pageCount = src.getPageCount()
  if (pageCount <= maxPages) return { preview: buffer, pageCount }

  const out = await PDFDocument.create()
  const copied = await out.copyPages(src, Array.from({ length: maxPages }, (_, i) => i))
  for (const page of copied) out.addPage(page)
  return { preview: Buffer.from(await out.save()), pageCount }
}

function visionOcrPrompt(ocrHint?: 'lehrwerk' | 'material'): string {
  if (ocrHint === 'lehrwerk') {
    return `Du liest die vorderen Seiten eines Schulbuchs (Schülerband).
Gib den erkannten Text in Lesereihenfolge wieder – kein Markdown, keine Erklärungen.
Bevorzuge vollständig:
1. Einband und Titelseite (Reihentitel, Band, Fach, Verlag, Jahrgangsstufe)
2. Impressum
3. Inhaltsverzeichnis (Kapitel und Unterpunkte mit Seitenzahlen, soweit lesbar)
Schreibe kein einzelnes Kapitel als Ganzes ab. Wenn etwas unleserlich ist, überspringe es still.`
  }
  return `Du bist eine OCR-/Texterkennung für deutschsprachige Unterrichtsmaterialien.
Extrahiere den gesamten lesbaren Text aus dem Dokument möglichst vollständig und in Lesereihenfolge.
Antworte ausschließlich mit dem erkannten Fließtext – kein Markdown, keine Erklärungen, keine Meta-Kommentare.
Wenn etwas unleserlich ist, überspringe es still.`
}

async function extractTextViaVision(
  buffer: Buffer,
  fileName: string,
  gesamt: AiSettings,
  maxPages?: number,
  maxOutputTokens?: number,
  ocrHint?: 'lehrwerk' | 'material',
): Promise<{ text: string; pageCount?: number; error?: string }> {
  // Texterkennung läuft immer über den Vision-Anbieter, auch innerhalb von Chat-Aufgaben.
  const settings = aiSettingsFuerRolle(gesamt, 'vision')
  const model = (settings.visionModel || settings.chatModel).trim()
  const parts: ChatPart[] = [
    {
      type: 'text',
      text: visionOcrPrompt(ocrHint),
    },
  ]

  let pageCount: number | undefined

  if (supportsNativePdf(settings.provider)) {
    parts.push({
      type: 'file',
      mimeType: 'application/pdf',
      base64: buffer.toString('base64'),
      fileName,
    })
  } else {
    const pages = await rasterizePdf(buffer, {
      maxPages: maxPages ?? MAX_OCR_PAGES,
      scale: 1.8,
    })
    if (!pages.length) {
      return {
        text: '',
        error: 'PDF-Seiten konnten nicht für die Vision-Extraktion gerendert werden.',
      }
    }
    pageCount = pages.length
    const chunks: string[] = []
    for (let start = 0; start < pages.length; start += 3) {
      const batchParts: ChatPart[] = [parts[0]!]
      for (const page of pages.slice(start, start + 3)) {
        batchParts.push(
          { type: 'text', text: `Seite ${page.pageNumber}:` },
          { type: 'image', mimeType: page.mimeType, base64: page.base64 },
        )
      }
      const result = await chatCompletion(settings, [{ role: 'user', parts: batchParts }], {
        model,
        temperature: 0,
        maxOutputTokens: maxOutputTokens ?? Math.min(settings.maxOutputTokens || 4000, 8000),
      })
      chunks.push(result.text.trim())
    }
    return { text: chunks.join('\n\n').trim(), pageCount }
  }

  const result = await chatCompletion(settings, [{ role: 'user', parts }], {
    model,
    temperature: 0,
    maxOutputTokens: maxOutputTokens ?? Math.min(settings.maxOutputTokens || 4000, 8000),
  })

  return { text: result.text.trim(), pageCount }
}

function truncate(text: string): string {
  // Nullbytes kann PostgreSQL weder in text noch in jsonb speichern.
  const normalized = entferneNullbytes(text).replace(/\r\n/g, '\n').normalize('NFC').trim()
  return normalized.length > MAX_TEXT_LENGTH
    ? normalized.slice(0, MAX_TEXT_LENGTH)
    : normalized
}
