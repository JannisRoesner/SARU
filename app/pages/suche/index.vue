<script setup lang="ts">
import { searchEntityTypes } from '#shared/utils/labels'
import type { MaterialSummary } from '~~/server/repositories/material.repository'
import type { LessonSummary } from '~~/server/repositories/lesson.repository'
import type { SeriesSummary } from '~~/server/repositories/series.repository'
import type { AbbildungSuchtreffer } from '~~/server/services/abbildungen/abbildung.service'

useHead({ title: 'Suchergebnisse' })

interface Treffer {
  entityType: 'material' | 'unterrichtsstunde' | 'reihe' | 'abbildung'
  entityId: string
  title: string
  snippet: string | null
  sourceLabel: string | null
  matchedIn: string[]
  score?: number
  datensatz: MaterialSummary | LessonSummary | SeriesSummary | AbbildungSuchtreffer
}

interface SuchErgebnis {
  query: string
  treffer: Treffer[]
  /** Einzelbilder aus Abbildungssammlungen – getrennt, damit sie die Liste nicht fluten. */
  abbildungen: Treffer[]
  anzahl: number
  vektorsucheAktiv: boolean
  proTyp: { material: number; unterrichtsstunde: number; reihe: number; abbildung: number }
}

/** Bildtreffer aus beiden Quellen (Nebensuche oder Typfilter „Abbildung“). */
const bildTreffer = computed(() => [
  ...(data.value?.abbildungen ?? []),
  ...(data.value?.treffer ?? []).filter((t) => t.entityType === 'abbildung'),
])
const listenTreffer = computed(() => (data.value?.treffer ?? []).filter((t) => t.entityType !== 'abbildung'))

interface GespeicherteSuche {
  id: string
  name: string
  query: string
  sort: string
  filters: Record<string, unknown>
}

const route = useRoute()
const router = useRouter()
const { aufruf, laeuft } = useApi()

const suche = ref(String(route.query.q ?? ''))
/** Begriff, nach dem tatsächlich gesucht wird – folgt der Eingabe mit kurzer Verzögerung. */
const begriff = ref(suche.value.trim())
const typen = ref<string[]>(
  typeof route.query.typ === 'string'
    ? route.query.typ.split(',').filter(Boolean)
    : [],
)
const speichernOffen = ref(false)
const speicherName = ref('')

const query = computed(() => ({
  q: begriff.value,
  entityTypes: typen.value.length ? typen.value.join(',') : undefined,
  limit: 40,
}))

// Parallel laden; gesucht wird erst, wenn die Eingabe kurz ruht (nicht bei jedem Tastendruck).
const [{ data, status, error, refresh }, { data: gespeichert, refresh: gespeichertLaden }] = await Promise.all([
  useFetch<SuchErgebnis>('/api/search', {
    query,
    watch: [query],
    immediate: Boolean(begriff.value),
  }),
  useFetch<GespeicherteSuche[]>('/api/search/saved', { default: () => [] }),
])

/** Abgeschickte Suchen (Aufruf mit Begriff, Eingabetaste) im Verlauf merken. */
function verlaufMerken() {
  const q = suche.value.trim()
  if (q.length < 2) return
  void $fetch('/api/search/verlauf', {
    method: 'POST',
    body: { q, anzahl: q === begriff.value ? (data.value?.anzahl ?? 0) : 0 },
  }).catch(() => undefined)
}

function absenden() {
  clearTimeout(timer)
  begriff.value = suche.value.trim()
  syncQuery()
  verlaufMerken()
}

onMounted(() => {
  if (begriff.value) verlaufMerken()
})

function syncQuery() {
  void router.replace({
    query: {
      q: suche.value.trim() || undefined,
      typ: typen.value.length ? typen.value.join(',') : undefined,
    },
  })
}

let timer: ReturnType<typeof setTimeout> | undefined
watch(suche, () => {
  clearTimeout(timer)
  timer = setTimeout(() => {
    begriff.value = suche.value.trim()
    syncQuery()
  }, 250)
})
watch(typen, syncQuery, { deep: true })

// Eine neue Suche aus der Kopfzeile ändert nur die Adresse; die Seite bleibt
// bestehen und muss Begriff und Typfilter von dort übernehmen.
watch(
  () => [route.query.q, route.query.typ],
  ([q, typ]) => {
    if (route.path !== '/suche') return
    const neuerBegriff = String(q ?? '').trim()
    const neueTypen = typeof typ === 'string' ? typ.split(',').filter(Boolean) : []
    if (neueTypen.join(',') !== typen.value.join(',')) typen.value = neueTypen
    // Stimmt der Begriff schon, kam die Änderung von syncQuery selbst.
    if (neuerBegriff === begriff.value) return
    clearTimeout(timer)
    suche.value = neuerBegriff
    begriff.value = neuerBegriff
    verlaufMerken()
  },
)

function typUmschalten(typ: string) {
  if (typen.value.includes(typ)) {
    typen.value = typen.value.filter((t) => t !== typ)
  } else {
    typen.value = [...typen.value, typ]
  }
}

function typAnzahl(typ: string): number | undefined {
  const zaehler = data.value?.proTyp
  if (!zaehler) return undefined
  if (typ === 'material') return zaehler.material
  if (typ === 'unterrichtsstunde') return zaehler.unterrichtsstunde
  if (typ === 'reihe') return zaehler.reihe
  if (typ === 'abbildung') return zaehler.abbildung
  return undefined
}

const chips = computed(() => {
  const liste: { key: string; label: string; clear: () => void }[] = []
  for (const typ of typen.value) {
    liste.push({
      key: typ,
      label: searchEntityTypes.label(typ as never),
      clear: () => typUmschalten(typ),
    })
  }
  return liste
})

async function sucheSpeichern() {
  const ok = await aufruf('/api/search/saved', {
    method: 'POST',
    body: {
      name: speicherName.value,
      query: suche.value.trim(),
      filters: { entityTypes: typen.value.length ? typen.value : undefined },
    },
    erfolgsmeldung: 'Suche gespeichert.',
  })
  if (ok) {
    speichernOffen.value = false
    speicherName.value = ''
    await gespeichertLaden()
  }
}

async function gespeicherteLaden(eintrag: GespeicherteSuche) {
  suche.value = eintrag.query
  const entityTypes = (eintrag.filters?.entityTypes as string[] | undefined) ?? []
  typen.value = entityTypes
  await aufruf(`/api/search/saved/${eintrag.id}`, { method: 'POST', stumm: true }).catch(() => null)
  syncQuery()
}

async function gespeicherteLoeschen(id: string) {
  const ok = await aufruf(`/api/search/saved/${id}`, {
    method: 'DELETE',
    erfolgsmeldung: 'Gespeicherte Suche entfernt.',
  })
  if (ok !== null) await gespeichertLaden()
}

const { favoritSetzen } = useMaterialAktionen(() => refresh())
</script>

<template>
  <div>
    <LayoutSeitenkopf
      kicker="Finden"
      titel="Suchergebnisse"
      untertitel="Titel, Notizen, Anhänge"
    >
      <template #aktionen>
        <UiButton
          variante="sekundaer"
          icon="bookmark"
          :disabled="!suche.trim()"
          @click="speichernOffen = true"
        >
          Speichern
        </UiButton>
      </template>
    </LayoutSeitenkopf>

    <div class="mb-5">
      <UiField label="Suchbegriff">
        <UiInput
          v-model="suche"
          icon="magnifying-glass"
          placeholder="z. B. Photosynthese, Einstieg, Klausur …"
          @keydown.enter="absenden"
        />
      </UiField>
    </div>

    <div class="mb-4 flex flex-wrap gap-2">
      <button
        v-for="opt in searchEntityTypes.options()"
        :key="opt.value"
        type="button"
        class="filter-chip"
        :class="typen.includes(opt.value) && 'filter-chip-aktiv'"
        @click="typUmschalten(opt.value)"
      >
        <UiIcon v-if="opt.icon" :name="opt.icon" fest />
        <span>{{ opt.label }}</span>
        <span
          v-if="suche.trim() && typAnzahl(opt.value) !== undefined"
          class="filter-chip-count"
          :aria-label="`${formatZahl(typAnzahl(opt.value)!)} Treffer`"
        >
          {{ formatZahl(typAnzahl(opt.value)!) }}
        </span>
      </button>
    </div>

    <div v-if="chips.length" class="mb-4 flex flex-wrap items-center gap-2">
      <span class="text-xs text-ink-subtle">Filter:</span>
      <button
        v-for="chip in chips"
        :key="chip.key"
        type="button"
        class="filter-chip filter-chip-aktiv"
        @click="chip.clear()"
      >
        <span>{{ chip.label }}</span>
        <UiIcon name="xmark" fest />
      </button>
    </div>

    <div v-if="gespeichert?.length" class="mb-6">
      <p class="mb-2 text-xs font-semibold tracking-wider text-ink-subtle uppercase">
        Gespeicherte Suchen
      </p>
      <div class="flex flex-wrap gap-2">
        <button
          v-for="eintrag in gespeichert"
          :key="eintrag.id"
          type="button"
          class="filter-chip group"
          @click="gespeicherteLaden(eintrag)"
        >
          <UiIcon name="bookmark" fest />
          <span>{{ eintrag.name }}</span>
          <span
            class="ml-1 rounded p-0.5 opacity-0 hover:bg-danger-soft hover:text-danger group-hover:opacity-100"
            title="Löschen"
            @click.stop="gespeicherteLoeschen(eintrag.id)"
          >
            <UiIcon name="xmark" fest />
          </span>
        </button>
      </div>
    </div>

    <UiFehlerzustand v-if="error" :text="toApiFehler(error).nachricht" @erneut="refresh()" />

    <template v-else-if="!suche.trim()">
      <UiLeerzustand
        icon="magnifying-glass"
        titel="Suche"
        text="Begriff eingeben oder Strg+K."
      />
    </template>

    <template v-else>
      <div class="mb-3 text-sm text-ink-muted">
        <p>
          <span class="font-medium text-ink">{{ formatZahl(data?.anzahl ?? 0) }}</span>
          Treffer
          <template v-if="data?.vektorsucheAktiv"> · inkl. Ähnlichkeitssuche</template>
        </p>
      </div>

      <UiSkelett v-if="status === 'pending'" art="liste" :zeilen="5" />
      <UiLeerzustand
        v-else-if="!(data?.treffer.length) && !bildTreffer.length"
        icon="magnifying-glass"
        titel="Keine Treffer"
        text="Probiere andere Begriffe oder entferne Filter."
      />

      <section v-if="status !== 'pending' && bildTreffer.length" class="mb-6">
        <h2 class="mb-2 flex items-center gap-1.5 text-sm font-semibold text-ink">
          <UiIcon name="images" fest class="text-primary" />
          Abbildungen
          <span class="font-normal text-ink-subtle">{{ formatZahl(bildTreffer.length) }}</span>
        </h2>
        <ul class="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          <li v-for="treffer in bildTreffer" :key="treffer.entityId">
            <NuxtLink
              :to="`/materialien/${(treffer.datensatz as AbbildungSuchtreffer).materialId}?abbildung=${treffer.entityId}`"
              class="group flex h-full flex-col overflow-hidden rounded-xl border border-line bg-surface hover:border-primary/40 hover:shadow-md"
            >
              <span class="flex aspect-[4/3] items-center justify-center overflow-hidden bg-surface-sunken">
                <img
                  :src="`/api/assets/${(treffer.datensatz as AbbildungSuchtreffer).assetId}/thumbnail`"
                  :alt="treffer.title"
                  loading="lazy"
                  class="max-h-full max-w-full object-contain"
                >
              </span>
              <span class="min-w-0 px-2 py-1.5">
                <span class="line-clamp-2 text-xs font-medium text-ink">{{ treffer.title }}</span>
                <span class="block truncate text-[11px] text-ink-subtle">
                  {{ (treffer.datensatz as AbbildungSuchtreffer).materialTitle }}
                </span>
              </span>
            </NuxtLink>
          </li>
        </ul>
      </section>

      <div v-if="status !== 'pending' && listenTreffer.length" class="space-y-2">
        <template v-for="treffer in listenTreffer" :key="`${treffer.entityType}-${treffer.entityId}`">
          <MaterialKarte
            v-if="treffer.entityType === 'material'"
            :material="treffer.datensatz as MaterialSummary"
            kompakt
            @favorit="favoritSetzen"
          />
          <StundeKarte
            v-else-if="treffer.entityType === 'unterrichtsstunde'"
            :stunde="treffer.datensatz as LessonSummary"
            kompakt
          />
          <ReiheKarte
            v-else
            :reihe="treffer.datensatz as SeriesSummary"
          />
          <SucheSnippet
            v-if="treffer.snippet"
            :text="treffer.snippet"
            class="treffer -mt-1 mb-3 rounded-lg bg-surface-sunken/60 px-3 py-2 text-xs leading-relaxed text-ink-muted"
          />
          <p
            v-else-if="treffer.matchedIn.includes('bild') && treffer.sourceLabel"
            class="-mt-1 mb-3 flex items-center gap-1.5 rounded-lg bg-surface-sunken/60 px-3 py-2 text-xs text-ink-muted"
          >
            <UiIcon name="image" />
            Passendes Seitenbild: {{ treffer.sourceLabel }}
          </p>
        </template>
      </div>
    </template>

    <UiModal v-model="speichernOffen" titel="Suche speichern" icon="bookmark">
      <UiField label="Name" pflicht>
        <UiInput v-model="speicherName" placeholder="z. B. Favoriten Biologie 9" data-autofokus />
      </UiField>
      <template #aktionen>
        <UiButton variante="sekundaer" @click="speichernOffen = false">Abbrechen</UiButton>
        <UiButton
          variante="primaer"
          :laedt="laeuft"
          :disabled="!speicherName.trim()"
          @click="sucheSpeichern"
        >
          Speichern
        </UiButton>
      </template>
    </UiModal>
  </div>
</template>
