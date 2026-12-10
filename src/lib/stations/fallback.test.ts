import { beforeEach, describe, expect, it, vi } from "vitest"

import { clearFallbackCache, searchFallbackStations, toFallbackDto } from "./fallback"

const station = (over: Record<string, unknown> = {}) => ({
  id: 12145,
  name: "Alcampo Jose Paulete",
  brand: { slug: "alcampo", name: "Alcampo" },
  address: "Calle Jose Paulete,",
  municipality: { name: "Madrid" },
  province: { name: "Madrid" },
  lat: 40.393806,
  lng: -3.654528,
  hours: "L-D: 24H",
  price: 1.299,
  distance_km: 4.92,
  web_url: "https://preciosgasolina.es/gasolineras/alcampo-12145/",
  ...over,
})

const params = { lat: 40.417, lng: -3.704, radiusKm: 10, fuel: "gasolina95" as const, sort: "price" as const, openNow: false, limit: 40 }
const okResponse = (stations: unknown[]) => new Response(JSON.stringify({ data: { stations } }), { status: 200 })

describe("fuente de respaldo", () => {
  beforeEach(() => clearFallbackCache())

  it("convierte una estación al DTO propio con el precio del combustible pedido", () => {
    const dto = toFallbackDto(station(), "diesel")!
    expect(dto).toMatchObject({ id: "pg-12145", brand: "ALCAMPO", locality: "Madrid", distanceKm: 4.9, open: true })
    expect(dto.prices).toEqual({ gasolina95: null, gasolina98: null, diesel: 1.299, dieselPremium: null, glp: null })
    expect(dto.sourceUrl).toContain("preciosgasolina.es")
  })

  it("descarta estaciones sin precio o con coordenadas rotas", () => {
    expect(toFallbackDto(station({ price: null }), "gasolina95")).toBeNull()
    expect(toFallbackDto(station({ lat: NaN }), "gasolina95")).toBeNull()
  })

  it("pide el combustible con el id de la API y cachea la respuesta", async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => okResponse([station()]))
    const first = await searchFallbackStations({ ...params, fuel: "glp" }, fetchImpl)
    const again = await searchFallbackStations({ ...params, fuel: "glp" }, fetchImpl)
    expect(first).toHaveLength(1)
    expect(again).toBe(first)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String(fetchImpl.mock.calls[0][0])).toContain("fuel=lpg")
  })

  it("propaga el error si la fuente de respaldo falla", async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => new Response("", { status: 429 }))
    await expect(searchFallbackStations(params, fetchImpl)).rejects.toThrow("429")
  })
})
