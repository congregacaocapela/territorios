import { reverseGeocodeWithGoogle } from './googleMaps'
import { normalizeStreetForMatch, streetMapPoints } from './territory'
import type { GeoPoint, GlobalMapData, StreetMapData, Territory } from '../types'

const EARTH_RADIUS_METERS = 6371000

export function normalizePolygonPoints(polygon: { points?: GeoPoint[] } | GeoPoint[]): [number, number][] {
  const points = Array.isArray(polygon) ? polygon : polygon.points ?? []
  return points
    .filter((point) => Number.isFinite(point?.lat) && Number.isFinite(point?.lng))
    .map((point) => [point.lat, point.lng] as [number, number])
}

export function territoryPolygons(territory: Territory): [number, number][][] {
  const global = territory.mapData?.global as GlobalMapData | undefined
  return (global?.polygons ?? []).map(normalizePolygonPoints).filter((poly) => poly.length >= 3)
}

export function hasTerritoryMapData(territory: Territory): boolean {
  const global = territory.mapData?.global as GlobalMapData | undefined
  if ((global?.polygons?.length ?? 0) > 0 || (global?.labels?.length ?? 0) > 0) return true
  for (const block of territory.blocks) {
    const blockMap = territory.mapData?.[String(block.name)] as Record<string, StreetMapData> | undefined
    if (blockMap && Object.values(blockMap).some((item) => streetMapPoints(item).length >= 2)) {
      return true
    }
  }
  return false
}

/** Distância Haversine em metros entre dois pontos [lat, lng] */
export function distanceMeters(a: [number, number], b: [number, number]): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b[0] - a[0])
  const dLng = toRad(b[1] - a[1])
  const lat1 = toRad(a[0])
  const lat2 = toRad(b[0])

  const sinLat = Math.sin(dLat / 2)
  const sinLng = Math.sin(dLng / 2)
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Distância mínima em metros de um ponto P até um segmento AB usando projeção planar local */
export function distanceToSegmentMeters(
  point: [number, number],
  start: [number, number],
  end: [number, number],
): number {
  const cosLat = Math.cos((point[0] * Math.PI) / 180)
  const meterPerDegLat = 111320
  const meterPerDegLng = 111320 * cosLat

  const px = 0
  const py = 0
  const ax = (start[1] - point[1]) * meterPerDegLng
  const ay = (start[0] - point[0]) * meterPerDegLat
  const bx = (end[1] - point[1]) * meterPerDegLng
  const by = (end[0] - point[0]) * meterPerDegLat

  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy

  if (lenSq === 0) return Math.hypot(px - ax, py - ay)

  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
  const projX = ax + t * dx
  const projY = ay + t * dy
  return Math.hypot(px - projX, py - projY)
}

export function distanceToPolylineMeters(point: [number, number], polyline: [number, number][]): number {
  if (polyline.length === 0) return Infinity
  if (polyline.length === 1) return distanceMeters(point, polyline[0])

  let min = Infinity
  for (let i = 0; i < polyline.length - 1; i += 1) {
    const dist = distanceToSegmentMeters(point, polyline[i], polyline[i + 1])
    if (dist < min) min = dist
  }
  return min
}

/** Algoritmo Ray-Casting para verificar se [lat, lng] está dentro de um polígono */
export function isPointInPolygon(point: [number, number], polygon: [number, number][]): boolean {
  if (polygon.length < 3) return false
  const [lat, lng] = point
  let inside = false

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [latI, lngI] = polygon[i]
    const [latJ, lngJ] = polygon[j]

    const intersects =
      lngI > lng !== lngJ > lng &&
      lat < ((latJ - latI) * (lng - lngI)) / (lngJ - lngI || Number.EPSILON) + latI

    if (intersects) inside = !inside
  }

  return inside
}

export function distanceToPolygonBorderMeters(point: [number, number], polygon: [number, number][]): number {
  if (polygon.length < 2) return Infinity
  const closed = [...polygon, polygon[0]]
  return distanceToPolylineMeters(point, closed)
}

export interface DetectedLocationMatch {
  territory: Territory
  blockName?: string
  streetName?: string
  distanceMeters: number
  insidePolygon: boolean
}

export function findStreetInBlockByCoords(
  territory: Territory,
  blockName: string,
  userPos: [number, number],
  maxMeters = 42,
): { streetName: string; distance: number } | undefined {
  const block = territory.blocks.find((item) => String(item.name) === blockName)
  const blockMap = territory.mapData?.[blockName] as Record<string, StreetMapData> | undefined
  if (!block || !blockMap) return undefined

  let best: { streetName: string; distance: number } | undefined
  for (const street of block.streets ?? []) {
    const points = streetMapPoints(blockMap[street.name])
    if (points.length < 2) continue
    const dist = distanceToPolylineMeters(userPos, points)
    if (dist <= maxMeters && (!best || dist < best.distance)) {
      best = { streetName: street.name, distance: dist }
    }
  }
  return best
}

export function matchRoadNameToBlockStreet(
  territory: Territory,
  blockName: string,
  roadName?: string,
): string | undefined {
  const targetNorm = normalizeStreetForMatch(roadName)
  if (!targetNorm || targetNorm.length < 3) return undefined

  const block = territory.blocks.find((item) => String(item.name) === blockName)
  if (!block?.streets?.length) return undefined

  for (const street of block.streets) {
    const sNorm = normalizeStreetForMatch(street.name)
    if (sNorm === targetNorm) return street.name
  }

  for (const street of block.streets) {
    const sNorm = normalizeStreetForMatch(street.name)
    if (sNorm.length >= 5 && (sNorm.includes(targetNorm) || targetNorm.includes(sNorm))) {
      return street.name
    }
  }

  return undefined
}

/**
 * Identifica em qual Território, Quadra e Rua o usuário está com base no GPS,
 * combinando polígonos, posições das letras das quadras, traçados das ruas e
 * opcionalmente o nome da via vindo da geocodificação reversa do OpenStreetMap.
 */
export function detectCurrentTerritoryLocation(
  territories: Territory[],
  userPos: [number, number],
  osmRoadName?: string,
): DetectedLocationMatch | undefined {
  let matchedTerritory: Territory | undefined
  let insidePolygon = false
  let bestPolyDist = Infinity

  // 1. Procura polígono que contém o ponto
  for (const territory of territories) {
    const polys = territoryPolygons(territory)
    if (polys.some((poly) => isPointInPolygon(userPos, poly))) {
      matchedTerritory = territory
      insidePolygon = true
      bestPolyDist = 0
      break
    }
  }

  // 2. Se estiver na calçada/borda (até 40m de um polígono, traçado de rua ou letra de quadra), pega o mais próximo
  if (!matchedTerritory) {
    for (const territory of territories) {
      const polys = territoryPolygons(territory)
      for (const poly of polys) {
        const dist = distanceToPolygonBorderMeters(userPos, poly)
        if (dist <= 40 && dist < bestPolyDist) {
          bestPolyDist = dist
          matchedTerritory = territory
        }
      }

      const global = territory.mapData?.global as GlobalMapData | undefined
      for (const label of global?.labels ?? []) {
        const dist = distanceMeters(userPos, [label.lat, label.lng])
        if (dist <= 75 && dist < bestPolyDist) {
          bestPolyDist = dist
          matchedTerritory = territory
        }
      }

      for (const block of territory.blocks) {
        const bName = String(block.name)
        const streetHit = findStreetInBlockByCoords(territory, bName, userPos, 35)
        if (streetHit && streetHit.distance < bestPolyDist) {
          bestPolyDist = streetHit.distance
          matchedTerritory = territory
        }
      }
    }
  }

  if (!matchedTerritory) return undefined

  // 3. Dentro do território encontrado, tenta primeiro achar o traçado de rua mais próximo (identifica quadra + rua com alta precisão)
  let bestStreetMatch: { blockName: string; streetName: string; distance: number } | undefined
  for (const block of matchedTerritory.blocks) {
    const bName = String(block.name)
    const hit = findStreetInBlockByCoords(matchedTerritory, bName, userPos, 36)
    if (hit && (!bestStreetMatch || hit.distance < bestStreetMatch.distance)) {
      bestStreetMatch = { blockName: bName, streetName: hit.streetName, distance: hit.distance }
    }
  }

  if (bestStreetMatch) {
    return {
      territory: matchedTerritory,
      blockName: bestStreetMatch.blockName,
      streetName: bestStreetMatch.streetName,
      distanceMeters: Math.round(bestStreetMatch.distance),
      insidePolygon,
    }
  }

  // 4. Caso não esteja sobre uma rua já traçada, identifica a Quadra pela letra mais próxima no mapa
  const global = matchedTerritory.mapData?.global as GlobalMapData | undefined
  let nearestBlockName: string | undefined
  let nearestLabelDist = Infinity

  for (const label of global?.labels ?? []) {
    const cleanText = String(label.text).trim()
    const blockExists = matchedTerritory.blocks.find(
      (b) => String(b.name).trim().toLocaleLowerCase('pt-BR') === cleanText.toLocaleLowerCase('pt-BR'),
    )
    const resolvedName = blockExists ? String(blockExists.name) : cleanText
    const dist = distanceMeters(userPos, [label.lat, label.lng])
    if (dist < nearestLabelDist) {
      nearestLabelDist = dist
      nearestBlockName = resolvedName
    }
  }

  if (!nearestBlockName && matchedTerritory.blocks.length === 1) {
    nearestBlockName = String(matchedTerritory.blocks[0].name)
  }

  // 5. Tenta cruzar o nome da rua do OpenStreetMap com as ruas da quadra detectada (ou de alguma quadra do território)
  let matchedStreetName: string | undefined
  if (osmRoadName) {
    if (nearestBlockName) {
      matchedStreetName = matchRoadNameToBlockStreet(matchedTerritory, nearestBlockName, osmRoadName)
    }
    if (!matchedStreetName) {
      const matchingBlocks: Array<{ blockName: string; streetName: string }> = []
      for (const block of matchedTerritory.blocks) {
        const bName = String(block.name)
        const sName = matchRoadNameToBlockStreet(matchedTerritory, bName, osmRoadName)
        if (sName) matchingBlocks.push({ blockName: bName, streetName: sName })
      }
      if (matchingBlocks.length === 1) {
        if (!nearestBlockName) nearestBlockName = matchingBlocks[0].blockName
        if (nearestBlockName === matchingBlocks[0].blockName) {
          matchedStreetName = matchingBlocks[0].streetName
        }
      }
    }
  }

  return {
    territory: matchedTerritory,
    blockName: nearestBlockName,
    streetName: matchedStreetName,
    distanceMeters: Math.round(Number.isFinite(nearestLabelDist) ? nearestLabelDist : bestPolyDist),
    insidePolygon,
  }
}

let lastReverseLookup: { pos: [number, number]; road?: string; timestamp: number } | null = null

export async function reverseGeocodeRoadName(
  pos: [number, number],
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (
    lastReverseLookup &&
    Date.now() - lastReverseLookup.timestamp < 15000 &&
    distanceMeters(pos, lastReverseLookup.pos) < 18
  ) {
    return lastReverseLookup.road
  }

  // Usa primeiro o Geocoder oficial do Google Maps
  try {
    const googleRoad = await reverseGeocodeWithGoogle(pos)
    if (signal?.aborted) return undefined
    if (googleRoad) {
      lastReverseLookup = { pos, road: googleRoad, timestamp: Date.now() }
      return googleRoad
    }
  } catch {
    // Caso a Geocoding API ainda não esteja habilitada na chave, usa fallback de rede abaixo
  }

  if (signal?.aborted) return undefined

  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(pos[0])}&lon=${encodeURIComponent(pos[1])}&zoom=18&addressdetails=1&accept-language=pt-BR`
  const response = await fetch(url, {
    signal,
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) return undefined

  const data = (await response.json()) as {
    name?: string
    address?: Record<string, string | undefined>
  }
  const addr = data.address ?? {}
  const road =
    addr.road ||
    addr.pedestrian ||
    addr.residential ||
    addr.living_street ||
    addr.path ||
    addr.footway ||
    data.name

  lastReverseLookup = { pos, road, timestamp: Date.now() }
  return road
}
