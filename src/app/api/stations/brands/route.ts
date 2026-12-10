import { connection, NextResponse } from "next/server"

import { topBrands } from "@/lib/stations/queries"

export async function GET() {
  // Sin esto Next prerrenderiza la ruta al compilar: exige DATABASE_URL en el build y congela las marcas de ese momento.
  await connection()
  return NextResponse.json({ brands: await topBrands() }, { headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" } })
}
