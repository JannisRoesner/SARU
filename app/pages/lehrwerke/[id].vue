<script setup lang="ts">
import { materialTypes } from '#shared/utils/labels'
import { gruppiereLehrwerkInhalt } from '#shared/utils/lehrwerk'
import { materialPfad } from '#shared/utils/material-pfad'
import type {
  LehrwerkInhaltItem,
  MaterialDetail,
  MaterialSummary,
} from '~~/server/repositories/material.repository'

const route = useRoute()
const id = computed(() => String(route.params.id))
const { darfObjekt, darfTeilen, darfAnlegen } = useSitzung()

const teilenOffen = ref(false)
const { aufruf } = useApi()

// Lehrwerk und Inhalt parallel laden statt nacheinander.
const [{ data, status, error, refresh }, { data: inhaltDaten, refresh: inhaltLaden }] = await Promise.all([
  useFetch<MaterialDetail>(() => `/api/materials/${id.value}`),
  useFetch<{ items: LehrwerkInhaltItem[] }>(() => `/api/materials/${id.value}/inhalt`, {
    default: () => ({ items: [] }),
  }),
])

/** Bearbeiten mit allgemeinem Recht oder – für Beitragende – am eigenen Inhalt. */
const darfBearbeiten = computed(() => darfObjekt(data.value?.ownerId))

useHead({ title: () => data.value?.title ?? 'Lehrwerk' })

watch(
  data,
  (wert) => {
    if (wert && wert.materialType !== 'lehrwerk') {
      void navigateTo(materialPfad(wert), { replace: true })
    }
  },
  { immediate: true },
)

const {
  favoritSetzen,
  alsVerwendetMerken,
  loeschen,
  lehrwerkMitInhaltLoeschen,
} = useMaterialAktionen(() => Promise.all([refresh(), inhaltLaden()]))

const loeschenOffen = ref(false)
const bearbeiten = ref(false)

async function lehrwerkLoeschen(mitInhalt = false) {
  const ok = mitInhalt
    ? await lehrwerkMitInhaltLoeschen(id.value)
    : await loeschen(id.value, 'Lehrwerk gelöscht.')
  loeschenOffen.value = false
  if (ok) await navigateTo('/lehrwerke')
}

const inhalt = computed(() => inhaltDaten.value?.items ?? [])
const inhaltSuche = ref('')
const pickerOffen = ref(false)
const vorschauOffen = ref(false)
const vorschauAssetId = ref<string | null>(null)
const vorschauTitel = ref<string | null>(null)
const ziehe = ref(false)
const dateiInput = ref<HTMLInputElement | null>(null)
const coverInput = ref<HTMLInputElement | null>(null)
const ersetzenInput = ref<HTMLInputElement | null>(null)

const gefilterterInhalt = computed(() => {
  const q = inhaltSuche.value.trim().toLowerCase()
  if (!q) return inhalt.value
  return inhalt.value.filter((item) => {
    const typ = materialTypes.label(item.materialType).toLowerCase()
    return item.title.toLowerCase().includes(q) || typ.includes(q)
  })
})

const gruppen = computed(() => gruppiereLehrwerkInhalt(gefilterterInhalt.value))

const suchtGerade = computed(() => Boolean(inhaltSuche.value.trim()))
const {
  offen: gruppeOffen,
  umschalten: gruppeUmschalten,
  alleZugeklappt,
  alleUmschalten,
} = useGruppenEinklappen(
  () => `saru.lehrwerk.zugeklappt.${id.value}`,
  () => gruppen.value.map((g) => g.id),
  suchtGerade,
)

const bereitsZugeordnet = computed(() => [id.value, ...inhalt.value.map((item) => item.id)])

const standardVariante = computed(
  () => data.value?.variants.find((v) => v.isDefault) ?? data.value?.variants[0] ?? null,
)

const hauptVorschau = computed(() => {
  const varianten = data.value?.variants ?? []
  for (const variante of [...varianten].sort(
    (a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sortOrder - b.sortOrder,
  )) {
    const asset = variante.assets.find((a) => a.kind === 'datei')
    if (asset) return asset
  }
  return null
})

const weitereBuchdateien = computed(() => {
  const hauptId = hauptVorschau.value?.id
  return (standardVariante.value?.assets ?? []).filter((asset) => asset.id !== hauptId)
})

function assetOeffnen(asset: {
  id: string
  kind: string
  url: string | null
  title?: string | null
  fileName?: string | null
}) {
  void alsVerwendetMerken(id.value)
  if (asset.kind === 'link' && asset.url) {
    window.open(asset.url, '_blank', 'noopener')
    return
  }
  vorschauAssetId.value = asset.id
  vorschauTitel.value = asset.title || asset.fileName || null
  vorschauOffen.value = true
}

function assetHerunterladen(assetId: string) {
  void alsVerwendetMerken(id.value)
  window.open(`/api/assets/${assetId}/download`, '_blank')
}

async function buchHochladen(files: FileList | null, meldung = 'Buchdatei hochgeladen.') {
  const file = files?.[0]
  if (!file || !standardVariante.value || hauptVorschau.value) return
  const body = new FormData()
  body.append('files', file)
  body.append('role', 'haupt')
  const ergebnis = await aufruf(`/api/variants/${standardVariante.value.id}/uploads`, {
    method: 'POST',
    body,
    erfolgsmeldung: meldung,
  })
  if (dateiInput.value) dateiInput.value.value = ''
  if (coverInput.value) coverInput.value.value = ''
  if (ergebnis) await refresh()
}

async function buchErsetzen(files: FileList | null) {
  const file = files?.[0]
  const alt = hauptVorschau.value
  if (!file || !standardVariante.value || !alt) return
  const geloescht = await aufruf(`/api/assets/${alt.id}`, {
    method: 'DELETE',
  })
  if (ersetzenInput.value) ersetzenInput.value.value = ''
  if (geloescht === null) return
  await refresh()
  const body = new FormData()
  body.append('files', file)
  body.append('role', 'haupt')
  const ergebnis = await aufruf(`/api/variants/${standardVariante.value.id}/uploads`, {
    method: 'POST',
    body,
    erfolgsmeldung: 'Buchdatei ersetzt.',
  })
  if (ergebnis) await refresh()
}

async function buchEntfernen() {
  if (!hauptVorschau.value) return
  const ok = await aufruf(`/api/assets/${hauptVorschau.value.id}`, {
    method: 'DELETE',
    erfolgsmeldung: 'Buchdatei entfernt.',
  })
  if (ok !== null) await refresh()
}

async function extraDateiEntfernen(assetId: string) {
  const ok = await aufruf(`/api/assets/${assetId}`, {
    method: 'DELETE',
    erfolgsmeldung: 'Datei entfernt.',
  })
  if (ok !== null) await refresh()
}

async function materialZuordnen(material: MaterialSummary) {
  const ergebnis = await aufruf(`/api/materials/${id.value}/relations`, {
    method: 'POST',
    body: {
      targetId: material.id,
      relationType: 'gehoert_zu',
      direction: 'eingehend',
    },
    erfolgsmeldung: 'Material zugeordnet.',
  })
  if (ergebnis) {
    await Promise.all([refresh(), inhaltLaden()])
  }
}

async function zuordnungLoesen(relationId: string) {
  const ok = await aufruf(`/api/relations/${relationId}`, {
    method: 'DELETE',
    erfolgsmeldung: 'Zuordnung entfernt.',
  })
  if (ok !== null) await Promise.all([refresh(), inhaltLaden()])
}
</script>

<template>
  <div>
    <UiFehlerzustand v-if="error" :text="toApiFehler(error).nachricht" @erneut="refresh()" />
    <UiSkelett v-else-if="status === 'pending' || !data" art="liste" :zeilen="8" />

    <template v-else-if="data.materialType === 'lehrwerk'">
      <div class="mb-2">
        <NuxtLink
          to="/lehrwerke"
          class="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-primary"
        >
          <UiIcon name="arrow-left" fest /> Lehrwerke
        </NuxtLink>
      </div>

      <header class="mb-6 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div class="min-w-0 max-w-3xl">
          <p class="seitenkopf-kicker">Lehrwerk</p>
          <h1 class="break-words text-3xl tracking-tight text-ink">{{ data.title }}</h1>
          <p v-if="data.description" class="mt-2 text-sm leading-relaxed text-ink-muted">
            {{ data.description }}
          </p>
          <div class="mt-3 flex flex-wrap gap-1.5">
            <UiBadge
              v-for="fach in data.subjects"
              :key="fach.id"
              :farbe="fach.color ?? undefined"
            >
              {{ fach.name }}
            </UiBadge>
            <UiBadge v-if="data.gradeLevels.length">
              {{ formatJahrgaenge(data.gradeLevels) }}
            </UiBadge>
            <UiBadge v-if="data.source" icon="quote-left">{{ data.source }}</UiBadge>
            <UiBadge icon="layer-group">
              {{ formatZahl(inhalt.length) }}
              {{ inhalt.length === 1 ? 'Material' : 'Materialien' }}
            </UiBadge>
            <UiBadge v-if="data.isArchived" icon="box-archive">Archiviert</UiBadge>
          </div>
        </div>

        <LayoutAktionen class="sm:ml-auto sm:justify-end">
          <UiToggle
            v-if="darfBearbeiten || darfAnlegen"
            v-model="bearbeiten"
            label="Bearbeiten"
          />
          <UiButton
            variante="still"
            :icon="data.isFavorite ? 'star' : 'star'"
            nur-icon
            :title="data.isFavorite ? 'Favorit entfernen' : 'Als Favorit'"
            @click="favoritSetzen(data.id, !data.isFavorite)"
          />
          <UiButton
            v-if="darfTeilen(data.ownerId)"
            variante="sekundaer"
            icon="share-nodes"
            @click="teilenOffen = true"
          >
            Teilen
          </UiButton>
          <UiButton
            v-if="!darfBearbeiten || bearbeiten"
            :to="`/materialien/${data.id}`"
            variante="sekundaer"
            icon="pen-to-square"
          >
            Angaben
          </UiButton>
          <UiButton
            v-if="darfBearbeiten && bearbeiten"
            variante="gefahr"
            icon="trash"
            nur-icon
            title="Lehrwerk löschen"
            @click="loeschenOffen = true"
          />
        </LayoutAktionen>
      </header>

      <div class="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <UiCard
          titel="Schulbuch"
          untertitel="Buchdatei"
          icon="book"
        >
          <div v-if="hauptVorschau" class="space-y-4">
            <div class="flex items-start gap-4">
              <MaterialVorschauMiniatur
                :asset-id="hauptVorschau.id"
                :file-name="hauptVorschau.fileName"
                :mime-type="hauptVorschau.mimeType"
                material-type="lehrwerk"
                groesse="lg"
                klickbar
                @klick="assetOeffnen(hauptVorschau)"
              />
              <div class="min-w-0 flex-1 space-y-3">
                <div>
                  <p class="font-medium text-ink">
                    {{ hauptVorschau.title || hauptVorschau.fileName }}
                  </p>
                  <p v-if="hauptVorschau.sizeBytes" class="text-sm text-ink-muted">
                    {{ formatBytes(hauptVorschau.sizeBytes) }}
                  </p>
                </div>
                <div class="flex flex-wrap gap-2">
                  <UiButton variante="primaer" icon="eye" @click="assetOeffnen(hauptVorschau)">
                    Öffnen
                  </UiButton>
                  <UiButton
                    variante="sekundaer"
                    icon="download"
                    @click="assetHerunterladen(hauptVorschau.id)"
                  >
                    Herunterladen
                  </UiButton>
                  <template v-if="darfBearbeiten && bearbeiten">
                    <input
                      ref="ersetzenInput"
                      type="file"
                      class="sr-only"
                      @change="buchErsetzen(($event.target as HTMLInputElement).files)"
                    >
                    <UiButton
                      variante="sekundaer"
                      icon="rotate-right"
                      @click="ersetzenInput?.click()"
                    >
                      Ersetzen
                    </UiButton>
                    <UiButton
                      variante="still"
                      icon="trash"
                      nur-icon
                      title="Buchdatei entfernen"
                      @click="buchEntfernen"
                    />
                  </template>
                </div>
              </div>
            </div>

            <ul v-if="weitereBuchdateien.length" class="space-y-1.5">
              <li
                v-for="asset in weitereBuchdateien"
                :key="asset.id"
                class="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm"
              >
                <UiIcon name="paperclip" fest class="text-ink-subtle" />
                <button
                  type="button"
                  class="min-w-0 flex-1 truncate text-left font-medium hover:text-primary"
                  @click="assetOeffnen(asset)"
                >
                  {{ asset.title || asset.fileName || 'Datei' }}
                </button>
                <UiButton
                  v-if="darfBearbeiten && bearbeiten"
                  variante="still"
                  groesse="sm"
                  icon="trash"
                  nur-icon
                  title="Datei entfernen"
                  @click="extraDateiEntfernen(asset.id)"
                />
              </li>
            </ul>
          </div>

          <UiLeerzustand
            v-else
            klein
            icon="book"
            titel="Noch keine Buchdatei"
            text="Keine Buchdatei."
          />

          <label
            v-if="darfBearbeiten && bearbeiten && !hauptVorschau"
            class="mt-4 flex cursor-pointer flex-col items-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors"
            :class="ziehe ? 'border-primary bg-primary-soft/40' : 'border-line'"
            @dragover.prevent="ziehe = true"
            @dragleave.prevent="ziehe = false"
            @drop.prevent="ziehe = false; buchHochladen(($event as DragEvent).dataTransfer?.files ?? null)"
          >
            <input
              ref="dateiInput"
              type="file"
              class="sr-only"
              @change="buchHochladen(($event.target as HTMLInputElement).files)"
            >
            <UiIcon name="cloud-arrow-up" class="mb-2 text-xl text-primary" />
            <span class="text-sm font-medium text-ink">Buchdatei hochladen</span>
          </label>
          <div v-if="darfBearbeiten && bearbeiten && !hauptVorschau" class="mt-3 text-center">
            <input
              ref="coverInput"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              class="sr-only"
              @change="buchHochladen(($event.target as HTMLInputElement).files, 'Cover hochgeladen.')"
            >
            <UiButton variante="sekundaer" icon="image" @click="coverInput?.click()">
              Cover hochladen
            </UiButton>
            <p class="mt-1 text-xs text-ink-muted">
              Für Lehrwerke ohne Buch, z. B. CD-ROMs: ein Bild dient als Cover.
            </p>
          </div>
        </UiCard>

        <div class="min-w-0 space-y-5">
          <div class="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div class="flex-1">
              <UiField>
                <UiInput
                  v-model="inhaltSuche"
                  icon="magnifying-glass"
                  placeholder="Lehrwerk durchsuchen …"
                  aria-label="Lehrwerk durchsuchen"
                />
              </UiField>
            </div>
            <UiButton
              v-if="darfAnlegen && bearbeiten"
              variante="sekundaer"
              icon="plus"
              @click="pickerOffen = true"
            >
              Zuordnen
            </UiButton>
            <UiButton
              v-if="darfAnlegen && bearbeiten"
              variante="sekundaer"
              icon="chalkboard-user"
              :to="`/materialien/neu/ki?typ=serviceband&lehrwerk=${data.id}`"
            >
              Serviceband
            </UiButton>
            <UiButton
              v-if="darfAnlegen && bearbeiten"
              variante="sekundaer"
              icon="book-bookmark"
              :to="`/materialien/neu/ki?typ=loesungsbuch&lehrwerk=${data.id}`"
            >
              Lösungsheft
            </UiButton>
          </div>

          <UiLeerzustand
            v-if="!inhalt.length"
            icon="layer-group"
            titel="Noch nichts zugeordnet"
            :text="
              darfBearbeiten
                ? 'Noch keine Zuordnungen. Schalte „Bearbeiten“ ein, um Material zuzuordnen.'
                : 'Noch keine Zuordnungen.'
            "
          />

          <UiLeerzustand
            v-else-if="!gruppen.length"
            klein
            icon="magnifying-glass"
            titel="Keine Treffer"
            text="Passe die Eingrenzung an."
          />

          <div v-if="gruppen.length > 1 && !suchtGerade" class="flex justify-end">
            <UiButton
              variante="still"
              groesse="sm"
              :icon="alleZugeklappt ? 'angles-down' : 'angles-up'"
              @click="alleUmschalten"
            >
              {{ alleZugeklappt ? 'Alle ausklappen' : 'Alle einklappen' }}
            </UiButton>
          </div>

          <section v-for="gruppe in gruppen" :key="gruppe.id" class="space-y-2">
            <h2 class="text-sm font-semibold text-ink">
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                :aria-expanded="gruppeOffen(gruppe.id)"
                :aria-controls="`lehrwerk-gruppe-${gruppe.id}`"
                @click="gruppeUmschalten(gruppe.id)"
              >
                <UiIcon
                  name="chevron-down"
                  fest
                  class="text-xs text-ink-subtle transition-transform duration-200"
                  :class="!gruppeOffen(gruppe.id) && '-rotate-90'"
                />
                <UiIcon :name="gruppe.icon" fest class="text-primary" />
                {{ gruppe.label }}
                <span class="font-normal text-ink-subtle">{{ gruppe.eintraege.length }}</span>
              </button>
            </h2>
            <div v-show="gruppeOffen(gruppe.id)" :id="`lehrwerk-gruppe-${gruppe.id}`" class="space-y-2">
              <div
                v-for="item in gruppe.eintraege"
                :key="item.id"
                class="flex items-stretch gap-2"
              >
                <MaterialKarte
                  class="min-w-0 flex-1"
                  :material="item"
                  :lehrwerk-id="data.id"
                  @favorit="favoritSetzen"
                />
                <UiButton
                  v-if="darfBearbeiten && bearbeiten"
                  class="self-center"
                  variante="still"
                  groesse="sm"
                  icon="xmark"
                  nur-icon
                  title="Vom Lehrwerk lösen"
                  @click="zuordnungLoesen(item.relationId)"
                />
              </div>
            </div>
          </section>
        </div>
      </div>
    </template>

    <MaterialAuswahlModal
      v-model="pickerOffen"
      titel="Material diesem Lehrwerk zuordnen"
      :ausschliessen="bereitsZugeordnet"
      :exclude-material-types="['lehrwerk']"
      @ausgewaehlt="materialZuordnen"
    />

    <MaterialVorschauModal
      v-model="vorschauOffen"
      :asset-id="vorschauAssetId"
      :titel="vorschauTitel"
      @herunterladen="assetHerunterladen"
    />

    <UiConfirm
      v-model="loeschenOffen"
      gefahr
      titel="Lehrwerk löschen?"
      :text="
        inhalt.length
          ? `Das Lehrwerk und die Buchdatei werden unwiderruflich entfernt. Die ${formatZahl(inhalt.length)} zugeordneten Materialien (Lösungsheft, Arbeitsblätter …) bleiben wahlweise erhalten – nur die Zuordnung entfällt – oder werden mitgelöscht.`
          : 'Das Lehrwerk und die Buchdatei werden unwiderruflich entfernt.'
      "
      :bestaetigen="inhalt.length ? 'Nur Lehrwerk löschen' : 'Ja, ich will löschen'"
      :zusatz="inhalt.length ? 'Mit Materialien löschen' : null"
      @bestaetigt="lehrwerkLoeschen()"
      @zusatz-bestaetigt="lehrwerkLoeschen(true)"
    />
    <FreigabeDialog
      v-if="data"
      v-model="teilenOffen"
      entity-type="material"
      :entity-id="data.id"
      :titel="data.title"
    />
  </div>
</template>
