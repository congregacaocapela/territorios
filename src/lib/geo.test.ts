import { describe, expect, it } from 'vitest'
import {
  detectCurrentTerritoryLocation,
  distanceMeters,
  distanceToPolylineMeters,
  hasTerritoryMapData,
  isPointInPolygon,
  matchRoadNameToBlockStreet,
} from './geo'
import type { Territory } from '../types'

const sampleTerritory: Territory = {
  id: '2',
  name: 'Capela Material de Construção',
  blocks: [
    {
      name: 'A',
      streets: [{ name: 'Rua João Correia', houses: '10, 20, 30' }],
    },
    {
      name: 'B',
      streets: [
        { name: 'Rua Guarapiranga', houses: '12, 24, 36' },
        { name: 'Rua Juneval Leonor', houses: '71, 73, 87' },
      ],
    },
  ],
  mapData: {
    global: {
      polygons: [
        {
          points: [
            { lat: -23.464, lng: -47.742 },
            { lat: -23.464, lng: -47.737 },
            { lat: -23.468, lng: -47.737 },
            { lat: -23.468, lng: -47.742 },
          ],
        },
      ],
      labels: [
        { lat: -23.467, lng: -47.741, text: 'A' },
        { lat: -23.4655, lng: -47.7395, text: 'B' },
      ],
    },
    B: {
      'Rua Guarapiranga': [
        { lat: -23.4655, lng: -47.7405 },
        { lat: -23.4655, lng: -47.7390 },
      ],
    },
  },
}

describe('geo helpers', () => {
  it('verifica ponto dentro e fora do polígono do território', () => {
    const poly: [number, number][] = [
      [-23.464, -47.742],
      [-23.464, -47.737],
      [-23.468, -47.737],
      [-23.468, -47.742],
    ]
    expect(isPointInPolygon([-23.466, -47.739], poly)).toBe(true)
    expect(isPointInPolygon([-23.470, -47.739], poly)).toBe(false)
  })

  it('calcula distância em metros entre coordenadas e até um traçado de rua', () => {
    const d = distanceMeters([-23.4655, -47.7400], [-23.4655, -47.7390])
    expect(d).toBeGreaterThan(90)
    expect(d).toBeLessThan(115)

    const lineDist = distanceToPolylineMeters(
      [-23.46555, -47.7398],
      [
        [-23.4655, -47.7405],
        [-23.4655, -47.7390],
      ],
    )
    expect(lineDist).toBeLessThan(10)
  })

  it('identifica território, quadra e rua automaticamente pelo traçado da rua', () => {
    const detected = detectCurrentTerritoryLocation([sampleTerritory], [-23.46552, -47.7398])
    expect(detected?.territory.id).toBe('2')
    expect(detected?.blockName).toBe('B')
    expect(detected?.streetName).toBe('Rua Guarapiranga')
    expect(detected?.insidePolygon).toBe(true)
  })

  it('identifica a quadra pela letra mais próxima e a rua pelo nome vindo do Google Geocoder quando não há traçado', () => {
    const detected = detectCurrentTerritoryLocation(
      [sampleTerritory],
      [-23.4669, -47.7409],
      'R. João Correia',
    )
    expect(detected?.territory.id).toBe('2')
    expect(detected?.blockName).toBe('A')
    expect(detected?.streetName).toBe('Rua João Correia')
  })

  it('faz correspondência normalizada de nomes de ruas e verifica presença de mapData', () => {
    expect(matchRoadNameToBlockStreet(sampleTerritory, 'B', 'Rua Juneval Leonor')).toBe('Rua Juneval Leonor')
    expect(hasTerritoryMapData(sampleTerritory)).toBe(true)
    expect(hasTerritoryMapData({ id: '99', name: 'Vazio', blocks: [] })).toBe(false)
  })
})
