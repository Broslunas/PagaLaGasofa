// Segunda fuente de precios: API pública de «Gasolina hoy» (preciosgasolina.es), gratuita y sin clave,
// con licencia CC BY 4.0 y los mismos datos del Geoportal de Gasolineras del Ministerio.
// Solo se usa cuando nuestra base no tiene catálogo (p. ej. MITECO caído desde el principio).
// Los datos van con hasta ~1 día de retraso (actualiza dos veces al día) y no se guardan en la base.
import { openStatus, timeZoneFor } from "./opening-hours"
import type { PriceMap, StationDto, StationFuel } from "./types"

export const FALLBACK_API = "https://api.preciosgasolina.es/v1"
export const FALLBACK_ATTRIBUTION =
  "Fuente: Gasolina hoy (preciosgasolina.es), con datos del Ministerio para la Transición Ecológica y el Reto Demográfico (Geoportal de Gasolineras)."
export const FALLBACK_ATTRIBUTION_URL = "https://preciosgasolina.es/"

const FUEL_PARAM: Record<StationFuel, string> = {
  gasolina95: "gasoline_95",
  gasolina98: "gasoline_98",
  diesel: "diesel",
  dieselPremium: "diesel_premium",
  glp: "lpg",
}

interface RawFallbackStation {
  id: number
  name?: string
  address?: string
  municipality?: { name?: string }
  province?: { name?: string }
  brand?: { name?: string } | null
  lat: number
  lng: number
  hours?: string
  price?: number | null
  distance_km?: number
  web_url?: string
}

const EMPTY_PRICES = (): PriceMap => ({ gasolina95: null, gasolina98: null, diesel: null, dieselPremium: null, glp: null })

/** Clave de marca igual que la de MITECO («El Corte Inglés» → «EL CORTE INGLES»). */
const brandKeyOf = (name: string) =>
  name.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9&+ ]/g, " ").replace(/\s+/g, " ").trim()

export function toFallbackDto(raw: RawFallbackStation, fuel: StationFuel, now = new Date()): StationDto | null {
  if (!Number.isFinite(raw.lat) || !Number.isFinite(raw.lng) || typeof raw.price !== "number") return null
  const schedule = raw.hours ?? ""
  const status = openStatus(schedule, now, timeZoneFor(raw.lat))
  return {
    id: `pg-${raw.id}`,
    name: raw.name ?? "Gasolinera",
    brand: raw.brand?.name ? brandKeyOf(raw.brand.name) : "",
    address: raw.address ?? "",
    locality: raw.municipality?.name ?? "",
    province: raw.province?.name ?? "",
    lat: raw.lat,
    lng: raw.lng,
    schedule,
    prices: { ...EMPTY_PRICES(), [fuel]: raw.price },
    ...(typeof raw.distance_km === "number" ? { distanceKm: Math.round(raw.distance_km * 10) / 10 } : {}),
    open: status.open,
    openLabel: status.label,
    sourceUrl: raw.web_url ?? FALLBACK_ATTRIBUTION_URL,
  }
}

export interface FallbackParams {
  lat: number
  lng: number
  radiusKm: number
  fuel: StationFuel
  sort: "price" | "distance"
  openNow: boolean
  limit: number
}

// Caché en memoria: el límite de la API es por IP (120/min) y todos nuestros usuarios salen por la misma.
const TTL_MS = 10 * 60_000
const MAX_ENTRIES = 300
const cache = new Map<string, { at: number; value: StationDto[] }>()

export const clearFallbackCache = () => cache.clear()

export async function searchFallbackStations(p: FallbackParams, fetchImpl: typeof fetch = fetch): Promise<StationDto[]> {
  const key = [p.lat, p.lng, p.radiusKm, p.fuel, p.sort, p.openNow, p.limit].join("|")
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value

  const url = new URL(`${FALLBACK_API}/stations/nearby`)
  url.searchParams.set("lat", String(p.lat))
  url.searchParams.set("lng", String(p.lng))
  url.searchParams.set("radius_km", String(p.radiusKm))
  url.searchParams.set("fuel", FUEL_PARAM[p.fuel])
  url.searchParams.set("sort", p.sort)
  // «Abierto ahora» se filtra después con el horario; se piden más candidatas (máximo de la API: 50).
  url.searchParams.set("limit", String(p.openNow ? 50 : Math.min(p.limit, 50)))

  const res = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8_000) })
  if (!res.ok) throw new Error(`Fuente de respaldo respondió ${res.status}`)
  const body = (await res.json()) as { data?: { stations?: RawFallbackStation[] } }

  const now = new Date()
  const dtos = (body.data?.stations ?? []).map((s) => toFallbackDto(s, p.fuel, now)).filter((s): s is StationDto => s !== null)
  const value = (p.openNow ? dtos.filter((s) => s.open !== false) : dtos).slice(0, p.limit)

  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string)
  cache.set(key, { at: Date.now(), value })
  return value
}
