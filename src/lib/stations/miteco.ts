// Lectura del feed de precios de MITECO (Ministerio para la Transición Ecológica).
// Sin dependencias: se usa tanto en el servidor como en el script de sincronización.

export const MITECO_URL =
  "https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/"

export interface StationPrices {
  gasolina95: number | null
  gasolina98: number | null
  diesel: number | null
  dieselPremium: number | null
  glp: number | null
}

export interface StationRecord {
  id: string
  /** Rótulo legible («Repsol», «Estación de servicio de X»). */
  name: string
  /** Clave de marca en mayúsculas sin acentos; vacía si no hay marca reconocible. */
  brand: string
  address: string
  locality: string
  municipality: string
  province: string
  postalCode: string
  lat: number
  lng: number
  schedule: string
  /** `false` en estaciones de venta restringida (cooperativas, flotas). */
  publicSale: boolean
  prices: StationPrices
}

type RawStation = Record<string, string | undefined>

/** «1,699» → 1.699; vacío o fuera de rango razonable → null. */
export function parsePrice(value: string | undefined): number | null {
  if (!value) return null
  const n = Number(value.replace(",", "."))
  return Number.isFinite(n) && n >= 0.3 && n <= 4 ? Math.round(n * 1000) / 1000 : null
}

const parseCoord = (value: string | undefined) => (value ? Number(value.replace(",", ".")) : NaN)

const SMALL_WORDS = new Set(["de", "del", "la", "las", "el", "los", "y", "e", "en", "a", "al", "con", "por", "para"])

/** «AVENIDA CASTILLA LA MANCHA, 26» → «Avenida Castilla la Mancha, 26». */
export function titleCaseEs(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .split(" ")
    .map((word, i) => {
      if (i > 0 && SMALL_WORDS.has(word)) return word
      if (/^(km|s\/n|n°|nº)$/.test(word)) return word
      return word.replace(/(^|[-(/.])([a-záéíóúüñ])/g, (_, sep: string, ch: string) => sep + ch.toUpperCase())
    })
    .join(" ")
}

/** Siglas que el title-case estropea («Bp» → «BP»). */
const fixAcronyms = (value: string) => value.replace(/\b(Bp|Gm|Ps|Eess|Ees)\b/g, (m) => m.toUpperCase())

export function brandKey(name: string): string {
  const key = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9&+ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  // Estaciones sin rótulo comercial: «Nº 10.935», «ESTACION DE SERVICIO X»…
  if (!key || /^N[O0]? ?\d/.test(key) || /^(E S|ES|EESS|ESTACION)/.test(key) || /^\d/.test(key)) return ""
  return key
}

/** Dentro de España peninsular, Baleares y Canarias; descarta coordenadas rotas del feed. */
export const inSpain = (lat: number, lng: number) => lat >= 27 && lat <= 44.5 && lng >= -19 && lng <= 5.5

export function toStationRecord(raw: RawStation): StationRecord | null {
  const id = raw["IDEESS"]?.trim()
  const lat = parseCoord(raw["Latitud"])
  const lng = parseCoord(raw["Longitud (WGS84)"])
  if (!id || !Number.isFinite(lat) || !Number.isFinite(lng) || !inSpain(lat, lng)) return null

  const rawName = (raw["Rótulo"] ?? "").trim()
  const brand = brandKey(rawName)
  const locality = titleCaseEs(raw["Localidad"] ?? "")
  const name = brand ? fixAcronyms(titleCaseEs(rawName)) : `Gasolinera de ${locality || titleCaseEs(raw["Municipio"] ?? "")}`.trim()

  return {
    id,
    name,
    brand,
    address: titleCaseEs(raw["Dirección"] ?? ""),
    locality,
    municipality: titleCaseEs(raw["Municipio"] ?? ""),
    province: titleCaseEs(raw["Provincia"] ?? ""),
    postalCode: (raw["C.P."] ?? "").trim(),
    lat,
    lng,
    schedule: (raw["Horario"] ?? "").trim(),
    publicSale: (raw["Tipo Venta"] ?? "P").trim().toUpperCase() !== "R",
    prices: {
      // E5 es la gasolina estándar; E10 solo si no hay E5.
      gasolina95: parsePrice(raw["Precio Gasolina 95 E5"]) ?? parsePrice(raw["Precio Gasolina 95 E10"]),
      gasolina98: parsePrice(raw["Precio Gasolina 98 E5"]) ?? parsePrice(raw["Precio Gasolina 98 E10"]),
      diesel: parsePrice(raw["Precio Gasoleo A"]),
      dieselPremium: parsePrice(raw["Precio Gasoleo Premium"]),
      glp: parsePrice(raw["Precio Gases licuados del petróleo"]),
    },
  }
}

export function parseMiteco(feed: { ListaEESSPrecio?: RawStation[]; ResultadoConsulta?: string }): StationRecord[] {
  if (feed.ResultadoConsulta && feed.ResultadoConsulta !== "OK") throw new Error(`MITECO: ${feed.ResultadoConsulta}`)
  const seen = new Set<string>()
  const out: StationRecord[] = []
  for (const raw of feed.ListaEESSPrecio ?? []) {
    const record = toStationRecord(raw)
    if (!record || seen.has(record.id)) continue
    seen.add(record.id)
    out.push(record)
  }
  return out
}

/** Reintentos ante fallos transitorios del Ministerio (503/502/504/429/408 y errores de red o timeout). */
const MAX_ATTEMPTS = 4
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000]
const ATTEMPT_TIMEOUT_MS = 25_000
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504])

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export interface FetchMitecoOptions {
  fetchImpl?: typeof fetch
  /** Espera entre reintentos; inyectable para los tests. */
  wait?: (ms: number) => Promise<void>
}

export async function fetchMiteco({ fetchImpl = fetch, wait = sleep }: FetchMitecoOptions = {}): Promise<StationRecord[]> {
  let lastError: Error = new Error("MITECO: sin respuesta")
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) await wait(RETRY_DELAYS_MS[attempt - 1] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1])
    try {
      const res = await fetchImpl(MITECO_URL, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS) })
      if (!res.ok) {
        lastError = new Error(`MITECO respondió ${res.status}`)
        if (RETRYABLE_STATUS.has(res.status)) continue
        throw lastError
      }
      // El feed lleva BOM UTF-8.
      const text = (await res.text()).replace(/^\uFEFF/, "")
      return parseMiteco(JSON.parse(text))
    } catch (error) {
      if (error === lastError) throw error // fallo no recuperable (p. ej. 404)
      // Red caída, timeout o cuerpo cortado/no JSON: se reintenta.
      lastError = error instanceof Error ? error : new Error(String(error))
    }
  }
  throw new Error(`${lastError.message} (tras ${MAX_ATTEMPTS} intentos)`)
}
