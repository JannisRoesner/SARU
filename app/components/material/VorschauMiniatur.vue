<script setup lang="ts">
import { isThumbnailCandidate } from '#shared/utils/thumbnail-candidate'
import { istMoodleBackupDatei, istMoodleKursMaterial, istH5pDatei, istH5pMaterial, materialVorschauIcon, materialZeigtIconVorschau } from '#shared/utils/moodle'

/**
 * Papierähnliche Dokument-Miniatur (paperless-Stil).
 * Lädt die Miniatur per fetch (kein <img src> auf 404 → weniger Konsolen-Spam)
 * und fällt bei Fehler auf Icon-Platzhalter zurück.
 */
const props = withDefaults(
  defineProps<{
    assetId?: string | null
    fileName?: string | null
    mimeType?: string | null
    materialType?: string | null
    /** Kompakte Kachel in Listen. */
    groesse?: 'sm' | 'md' | 'lg'
    klickbar?: boolean
    /** Adresse der Datei-Endpunkte; für Freigabe-Links `/api/geteilt/<schlüssel>/dateien`. */
    apiBasis?: string
  }>(),
  {
    apiBasis: '/api/assets',
    assetId: null,
    fileName: null,
    mimeType: null,
    materialType: null,
    groesse: 'md',
    klickbar: false,
  },
)

const emit = defineEmits<{ klick: [] }>()

const geladen = ref(false)
const fehler = ref(false)
const src = ref<string | null>(null)
let objectUrl: string | null = null

/**
 * Erst laden, wenn die Kachel in die Nähe des sichtbaren Bereichs kommt. Lange Listen
 * (Lehrwerk-Inhalt mit hunderten Dateien) würden sonst alle Miniaturen auf einmal
 * anfordern – und der Server müsste fehlende sofort alle erzeugen.
 */
const wurzel = ref<HTMLElement | null>(null)
const sichtbar = ref(false)
let beobachter: IntersectionObserver | undefined

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined' || !wurzel.value) {
    sichtbar.value = true
    return
  }
  beobachter = new IntersectionObserver(
    (eintraege) => {
      if (eintraege.some((eintrag) => eintrag.isIntersecting)) {
        sichtbar.value = true
        beobachter?.disconnect()
        beobachter = undefined
      }
    },
    { rootMargin: '300px' },
  )
  beobachter.observe(wurzel.value)
})

const zeigtIconVorschau = computed(
  () => materialZeigtIconVorschau(props.materialType, props.fileName),
)

const vorschauStil = computed<'moodle' | 'h5p' | null>(() => {
  if (istMoodleKursMaterial(props.materialType) || istMoodleBackupDatei(props.fileName)) return 'moodle'
  if (istH5pMaterial(props.materialType) || istH5pDatei(props.fileName)) return 'h5p'
  return null
})

const hatMiniatur = computed(() => {
  if (zeigtIconVorschau.value) return false
  if (!props.assetId) return false
  return isThumbnailCandidate(props.mimeType, props.fileName)
})

const icon = computed(() => materialVorschauIcon(props.materialType, props.fileName))

const mass = computed(() => {
  if (props.groesse === 'sm') return 'h-14 w-11'
  if (props.groesse === 'lg') return 'h-40 w-28'
  return 'h-24 w-[4.5rem]'
})

function beiKlick(event: Event) {
  if (!props.klickbar) return
  event.preventDefault()
  event.stopPropagation()
  emit('klick')
}

function revokeObjectUrl() {
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl)
    objectUrl = null
  }
}

async function ladeMiniatur(assetId: string) {
  geladen.value = false
  fehler.value = false
  revokeObjectUrl()
  src.value = null

  try {
    const response = await fetch(`${props.apiBasis}/${assetId}/thumbnail`, {
      credentials: 'same-origin',
    })
    if (!response.ok) {
      fehler.value = true
      return
    }
    const blob = await response.blob()
    objectUrl = URL.createObjectURL(blob)
    src.value = objectUrl
  } catch {
    fehler.value = true
  }
}

watch(
  () => (hatMiniatur.value && sichtbar.value ? props.assetId : null),
  (assetId) => {
    if (!assetId) {
      geladen.value = false
      fehler.value = false
      revokeObjectUrl()
      src.value = null
      return
    }
    void ladeMiniatur(assetId)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  beobachter?.disconnect()
  revokeObjectUrl()
})
</script>

<template>
  <component
    :is="klickbar ? 'button' : 'div'"
    ref="wurzel"
    type="button"
    class="vorschau-miniatur relative shrink-0 overflow-hidden rounded-md border border-line bg-surface-sunken shadow-sm"
    :class="[
      mass,
      klickbar && 'cursor-pointer transition hover:border-primary hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
    ]"
    :title="klickbar ? 'Vorschau öffnen' : undefined"
    :aria-label="klickbar ? `Vorschau von ${fileName || 'Dokument'}` : undefined"
    @click="beiKlick"
  >
    <img
      v-if="src && !fehler"
      :src="src"
      alt=""
      class="absolute inset-0 size-full object-cover object-top"
      :class="geladen ? 'opacity-100' : 'opacity-0'"
      loading="lazy"
      @load="geladen = true"
      @error="fehler = true"
    >
    <span
      v-if="!src || fehler || !geladen"
      class="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-gradient-to-b from-surface to-surface-sunken text-ink-subtle"
      :class="[
        vorschauStil === 'moodle' && 'moodle-vorschau',
        vorschauStil === 'h5p' && 'h5p-vorschau',
      ]"
    >
      <UiIcon :name="icon" fest class="text-lg opacity-80" />
      <span
        v-if="dateiEndung(fileName)"
        class="text-[0.6rem] font-semibold uppercase tracking-wide"
      >
        {{ dateiEndung(fileName) }}
      </span>
    </span>
  </component>
</template>

<style scoped>
.moodle-vorschau {
  background: linear-gradient(160deg, rgb(249 128 18 / 0.14), var(--surface-sunken));
  color: #f98012;
}

.h5p-vorschau {
  background: linear-gradient(160deg, color-mix(in oklch, var(--color-accent) 16%, transparent), var(--surface-sunken));
  color: var(--color-accent);
}
</style>
