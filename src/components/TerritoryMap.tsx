/* eslint-disable @typescript-eslint/no-explicit-any */
import { AlertTriangle, ArrowRight, KeyRound, LoaderCircle, LocateFixed, Navigation } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useUserLocation } from '../hooks/useUserLocation'
import {
  detectCurrentTerritoryLocation,
  distanceMeters,
  findStreetInBlockByCoords,
  isPointInPolygon,
  matchRoadNameToBlockStreet,
  normalizePolygonPoints,
  territoryPolygons,
} from '../lib/geo'
import {
  createHtmlOverlay,
  getGoogleMapsApiKey,
  loadGoogleMaps,
  onGoogleMapsAuthFailure,
  type GoogleMapsApi,
  type HtmlOverlayHandle,
} from '../lib/googleMaps'
import { normalizeId, streetMapPoints, territoryHouseStats } from '../lib/territory'
import type { GlobalMapData, StreetMapData, Territory } from '../types'

export const fallbackCenter: [number, number] = [-23.466, -47.74]

const TERRITORY_PALETTE = [
  '#1f7a62',
  '#c95d38',
  '#2b6399',
  '#8c4f8f',
  '#b57c24',
  '#3e7d34',
  '#ad3b54',
  '#237c8c',
]

export function territoryColor(id: string | number) {
  const num = Number(id) || 0
  return TERRITORY_PALETTE[Math.abs(num) % TERRITORY_PALETTE.length]
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character] ?? character)
}

function polygonCentroid(points: [number, number][]): [number, number] {
  const sum = points.reduce((acc, pt) => [acc[0] + pt[0], acc[1] + pt[1]], [0, 0])
  return [sum[0] / points.length, sum[1] / points.length]
}

export function useGoogleMapInstance(
  initialCenter: [number, number],
  initialZoom: number,
  defaultHybrid = false,
) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [sdk, setSdk] = useState<{ maps: GoogleMapsApi; map: any }>()
  const [loadError, setLoadError] = useState<string>()
  const [authError, setAuthError] = useState(false)
  const apiKey = getGoogleMapsApiKey()

  useEffect(() => {
    return onGoogleMapsAuthFailure(() => setAuthError(true))
  }, [])

  useEffect(() => {
    if (!apiKey || !containerRef.current) return
    let cancelled = false

    loadGoogleMaps()
      .then((maps) => {
        if (cancelled || !containerRef.current) return
        const map = new maps.Map(containerRef.current, {
          center: { lat: initialCenter[0], lng: initialCenter[1] },
          zoom: initialZoom,
          mapTypeId: defaultHybrid ? 'hybrid' : 'roadmap',
          mapTypeControl: true,
          mapTypeControlOptions: {
            mapTypeIds: ['roadmap', 'hybrid'],
          },
          streetViewControl: false,
          fullscreenControl: true,
          gestureHandling: 'greedy',
          clickableIcons: false,
        })
        setSdk({ maps, map })
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Erro ao iniciar o Google Maps.')
        }
      })

    return () => {
      cancelled = true
    }
    // Inicializa a instância do mapa apenas uma vez por montagem do container
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey])

  return { containerRef, sdk, apiKey, loadError, authError }
}

export function GoogleMapConfigNotice({
  apiKey,
  loadError,
  authError,
}: {
  apiKey: string
  loadError?: string
  authError?: boolean
}) {
  if (!apiKey) {
    return (
      <div className="google-map-setup">
        <KeyRound size={28} />
        <strong>Configure sua chave do Google Maps</strong>
        <p>
          Adicione <code>VITE_GOOGLE_MAPS_API_KEY=sua_chave_aqui</code> nos arquivos <code>.env.local</code> e{' '}
          <code>.env.production</code> (e nas variáveis do Cloudflare Workers) ativando a{' '}
          <strong>Maps JavaScript API</strong> e a <strong>Geocoding API</strong> no Google Cloud.
        </p>
      </div>
    )
  }

  if (authError) {
    return (
      <div className="google-map-setup google-map-setup--error">
        <AlertTriangle size={28} />
        <strong>Chave do Google Maps recusada pelo Google</strong>
        <p>
          Verifique no Google Cloud Console se a <strong>Maps JavaScript API</strong> está ativada, se o faturamento da conta está vinculado e se o domínio atual está liberado nas restrições da chave.
        </p>
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="google-map-setup google-map-setup--error">
        <AlertTriangle size={28} />
        <strong>Não foi possível abrir o Google Maps</strong>
        <p>{loadError}</p>
      </div>
    )
  }

  return null
}

function fitGoogleMapPoints(maps: GoogleMapsApi, map: any, points: [number, number][], maxZoom = 18) {
  if (!points.length) return
  if (points.length === 1) {
    map.setCenter({ lat: points[0][0], lng: points[0][1] })
    map.setZoom(17)
    return
  }
  const bounds = new maps.LatLngBounds()
  for (const [lat, lng] of points) {
    bounds.extend({ lat, lng })
  }
  map.fitBounds(bounds, 40)
  const listener = maps.event.addListener(map, 'idle', () => {
    listener.remove()
    if (map.getZoom() > maxZoom) {
      map.setZoom(maxZoom)
    }
  })
}

function useGoogleUserLocationMarker(
  sdk: { maps: GoogleMapsApi; map: any } | undefined,
  position?: [number, number],
  accuracy?: number,
) {
  const markerRef = useRef<any>(null)
  const circleRef = useRef<any>(null)

  useEffect(() => {
    if (!sdk || !position) {
      markerRef.current?.setMap(null)
      circleRef.current?.setMap(null)
      return
    }

    const { maps, map } = sdk
    const latLng = { lat: position[0], lng: position[1] }

    if (!markerRef.current) {
      markerRef.current = new maps.Marker({
        position: latLng,
        map,
        title: 'Sua localização atual',
        zIndex: 999,
        icon: {
          path: maps.SymbolPath.CIRCLE,
          scale: 8,
          fillColor: '#2563eb',
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 3,
        },
      })
    } else {
      markerRef.current.setPosition(latLng)
      markerRef.current.setMap(map)
    }

    if (accuracy && accuracy < 250) {
      if (!circleRef.current) {
        circleRef.current = new maps.Circle({
          center: latLng,
          radius: accuracy,
          map,
          clickable: false,
          strokeColor: '#2563eb',
          strokeOpacity: 0.45,
          strokeWeight: 1,
          fillColor: '#3b82f6',
          fillOpacity: 0.14,
        })
      } else {
        circleRef.current.setCenter(latLng)
        circleRef.current.setRadius(accuracy)
        circleRef.current.setMap(map)
      }
    } else {
      circleRef.current?.setMap(null)
    }
  }, [accuracy, position, sdk])

  useEffect(() => {
    return () => {
      markerRef.current?.setMap(null)
      circleRef.current?.setMap(null)
    }
  }, [])
}

export function GlobalTerritoryMap({ data, onBlockSelect }: { data?: GlobalMapData; onBlockSelect?: (block: string) => void }) {
  const gps = useUserLocation(true, false)
  const polygons = useMemo(() => (data?.polygons ?? []).map(normalizePolygonPoints).filter((item) => item.length > 2), [data])
  const allPoints = useMemo(() => {
    const polyPts = polygons.flat()
    const labelPts = (data?.labels ?? []).map((item) => [item.lat, item.lng] as [number, number])
    return [...polyPts, ...labelPts]
  }, [data?.labels, polygons])

  const { containerRef, sdk, apiKey, loadError, authError } = useGoogleMapInstance(
    allPoints[0] ?? fallbackCenter,
    16,
  )

  useGoogleUserLocationMarker(sdk, gps.position, gps.accuracy)

  useEffect(() => {
    if (!sdk) return
    const { maps, map } = sdk
    const drawnPolys = polygons.map(
      (points) =>
        new maps.Polygon({
          paths: points.map(([lat, lng]) => ({ lat, lng })),
          strokeColor: '#1f7a62',
          strokeOpacity: 0.95,
          strokeWeight: 3,
          fillColor: '#46a98d',
          fillOpacity: 0.25,
          clickable: false,
          map,
        }),
    )

    const overlays: HtmlOverlayHandle[] = (data?.labels ?? []).map((label) =>
      createHtmlOverlay(maps, map, {
        position: { lat: label.lat, lng: label.lng },
        className: 'gmap-block-badge',
        html: `<span>${escapeHtml(label.text)}</span>`,
        title: `Quadra ${label.text}`,
        clickable: true,
        zIndex: 40,
        onClick: () => onBlockSelect?.(label.text),
      }),
    )

    fitGoogleMapPoints(maps, map, allPoints, 18)

    return () => {
      drawnPolys.forEach((poly) => poly.setMap(null))
      overlays.forEach((ov) => ov.setMap(null))
    }
  }, [allPoints, data?.labels, onBlockSelect, polygons, sdk])

  const notice = GoogleMapConfigNotice({ apiKey, loadError, authError })
  if (notice) return <div className="map-frame">{notice}</div>

  return (
    <div className="map-frame">
      <button
        type="button"
        className="map-gps-button"
        onClick={() => {
          if (gps.position && sdk) {
            sdk.map.panTo({ lat: gps.position[0], lng: gps.position[1] })
            sdk.map.setZoom(Math.max(sdk.map.getZoom(), 17))
          } else {
            gps.refresh()
          }
        }}
        title="Centralizar na minha localização"
      >
        {gps.locating ? <LoaderCircle size={17} className="spin" /> : <LocateFixed size={17} />}
        <span>Minha localização</span>
      </button>
      <div ref={containerRef} className="leaflet-map" />
    </div>
  )
}

export function StreetTerritoryMap({ data }: { data?: StreetMapData }) {
  const gps = useUserLocation(true, false)
  const points = useMemo(() => streetMapPoints(data), [data])
  const { containerRef, sdk, apiKey, loadError, authError } = useGoogleMapInstance(
    points[0] ?? gps.position ?? fallbackCenter,
    18,
  )

  useGoogleUserLocationMarker(sdk, gps.position, gps.accuracy)

  useEffect(() => {
    if (!sdk) return
    const { maps, map } = sdk
    let line: any = null
    if (points.length > 1) {
      line = new maps.Polyline({
        path: points.map(([lat, lng]) => ({ lat, lng })),
        strokeColor: '#d85535',
        strokeOpacity: 0.9,
        strokeWeight: 7,
        map,
      })
      fitGoogleMapPoints(maps, map, points, 19)
    } else if (gps.position) {
      map.setCenter({ lat: gps.position[0], lng: gps.position[1] })
    }

    return () => {
      line?.setMap(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, sdk])

  const notice = GoogleMapConfigNotice({ apiKey, loadError, authError })
  if (notice) return <div className="map-frame">{notice}</div>

  return (
    <div className="map-frame">
      <button
        type="button"
        className="map-gps-button"
        onClick={() => {
          if (gps.position && sdk) {
            sdk.map.panTo({ lat: gps.position[0], lng: gps.position[1] })
            sdk.map.setZoom(Math.max(sdk.map.getZoom(), 18))
          } else {
            gps.refresh()
          }
        }}
        title="Centralizar na minha localização"
      >
        {gps.locating ? <LoaderCircle size={17} className="spin" /> : <LocateFixed size={17} />}
        <span>Minha localização</span>
      </button>
      <div ref={containerRef} className="leaflet-map" />
      {!points.length && <p className="map-empty">Este trajeto ainda não possui coordenadas.</p>}
    </div>
  )
}

export function PortalGeneralMap({
  territories,
  onOpenTarget,
}: {
  territories: Territory[]
  onOpenTarget: (territoryId: string, blockName?: string, streetName?: string, autoDetectedStreet?: boolean) => void
}) {
  const gps = useUserLocation(true, true)
  const [autoCenteredOnce, setAutoCenteredOnce] = useState(false)
  const hasFittedInitialBounds = useRef(false)
  const latestGpsRef = useRef<{ position?: [number, number]; roadName?: string }>({})
  latestGpsRef.current = { position: gps.position, roadName: gps.roadName }

  const onOpenTargetRef = useRef(onOpenTarget)
  onOpenTargetRef.current = onOpenTarget

  const mappedTerritories = useMemo(
    () =>
      territories.filter((territory) => {
        const global = territory.mapData?.global as GlobalMapData | undefined
        return (global?.polygons?.length ?? 0) > 0 || (global?.labels?.length ?? 0) > 0
      }),
    [territories],
  )

  const allPoints = useMemo(() => {
    const pts: [number, number][] = []
    for (const territory of mappedTerritories) {
      for (const poly of territoryPolygons(territory)) {
        pts.push(...poly)
      }
      const global = territory.mapData?.global as GlobalMapData | undefined
      for (const label of global?.labels ?? []) {
        if (Number.isFinite(label.lat) && Number.isFinite(label.lng)) {
          pts.push([label.lat, label.lng])
        }
      }
    }
    return pts
  }, [mappedTerritories])

  const { containerRef, sdk, apiKey, loadError, authError } = useGoogleMapInstance(
    allPoints[0] ?? fallbackCenter,
    15,
  )

  useGoogleUserLocationMarker(sdk, gps.position, gps.accuracy)

  const detected = useMemo(() => {
    if (!gps.position) return undefined
    return detectCurrentTerritoryLocation(territories, gps.position, gps.roadName)
  }, [gps.position, gps.roadName, territories])

  const fallbackRoadSuggestions = useMemo(() => {
    if (detected || !gps.roadName) return []
    const matches: Array<{ territory: Territory; blockName: string; streetName: string }> = []
    for (const territory of territories) {
      for (const block of territory.blocks) {
        const bName = String(block.name)
        const streetName = matchRoadNameToBlockStreet(territory, bName, gps.roadName)
        if (streetName) {
          matches.push({ territory, blockName: bName, streetName })
        }
      }
    }
    return matches.slice(0, 6)
  }, [detected, gps.roadName, territories])

  useEffect(() => {
    if (!sdk || autoCenteredOnce || !gps.position || !detected) return
    setAutoCenteredOnce(true)
    sdk.map.panTo({ lat: gps.position[0], lng: gps.position[1] })
    sdk.map.setZoom(Math.max(sdk.map.getZoom(), 17))
  }, [autoCenteredOnce, detected, gps.position, sdk])

  useEffect(() => {
    if (!sdk) return
    const { maps, map } = sdk
    const polygonsCreated: any[] = []
    const overlaysCreated: HtmlOverlayHandle[] = []
    const infoWindow = new maps.InfoWindow()

    function handleQuadraClick(territory: Territory, labelText: string, labelPos: [number, number]) {
      const cleanBlock = String(labelText).trim()
      const matchedBlock = territory.blocks.find(
        (b) => String(b.name).trim().toLocaleLowerCase('pt-BR') === cleanBlock.toLocaleLowerCase('pt-BR'),
      )
      const blockName = matchedBlock ? String(matchedBlock.name) : cleanBlock
      const { position, roadName } = latestGpsRef.current

      if (position) {
        const byCoords = findStreetInBlockByCoords(territory, blockName, position, 48)
        if (byCoords) {
          onOpenTargetRef.current(territory.id, blockName, byCoords.streetName, true)
          return
        }

        const nearThisQuadra =
          distanceMeters(position, labelPos) <= 180 ||
          territoryPolygons(territory).some((poly) => isPointInPolygon(position, poly))

        if (nearThisQuadra && roadName) {
          const byRoadName = matchRoadNameToBlockStreet(territory, blockName, roadName)
          if (byRoadName) {
            onOpenTargetRef.current(territory.id, blockName, byRoadName, true)
            return
          }
        }
      }

      onOpenTargetRef.current(territory.id, blockName)
    }

    for (const territory of mappedTerritories) {
      const color = territoryColor(territory.id)
      const polys = territoryPolygons(territory)
      const global = territory.mapData?.global as GlobalMapData | undefined
      const isCurrentTerritory = detected?.territory.id === territory.id
      const stats = territoryHouseStats(territory)

      for (const points of polys) {
        const poly = new maps.Polygon({
          paths: points.map(([lat, lng]) => ({ lat, lng })),
          strokeColor: color,
          strokeOpacity: 0.95,
          strokeWeight: isCurrentTerritory ? 4 : 2.5,
          fillColor: color,
          fillOpacity: isCurrentTerritory ? 0.34 : 0.18,
          map,
        })

        maps.event.addListener(poly, 'click', (event: any) => {
          const wrapper = document.createElement('div')
          wrapper.className = 'general-map-popup'
          wrapper.innerHTML = `
            <small>TERRITÓRIO ${escapeHtml(normalizeId(territory.id))}</small>
            <strong>${escapeHtml(territory.name)}</strong>
            <span>${territory.blocks.length} quadras · ${stats.progress}% visitado</span>
          `
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'button button--primary button--small'
          btn.textContent = 'Abrir território'
          btn.addEventListener('click', () => onOpenTargetRef.current(territory.id))
          wrapper.appendChild(btn)

          infoWindow.setContent(wrapper)
          infoWindow.setPosition(event.latLng)
          infoWindow.open(map)
        })

        polygonsCreated.push(poly)
      }

      if (polys[0]) {
        const [cLat, cLng] = polygonCentroid(polys[0])
        overlaysCreated.push(
          createHtmlOverlay(maps, map, {
            position: { lat: cLat, lng: cLng },
            className: 'map-territory-badge',
            html: `<span style="border-color:${color};color:${color}">T-${escapeHtml(normalizeId(territory.id))}</span>`,
            clickable: false,
            zIndex: 25,
          }),
        )
      }

      for (const label of global?.labels ?? []) {
        const isCurrentQuadra =
          isCurrentTerritory &&
          detected?.blockName?.toLocaleLowerCase('pt-BR') === String(label.text).trim().toLocaleLowerCase('pt-BR')

        overlaysCreated.push(
          createHtmlOverlay(maps, map, {
            position: { lat: label.lat, lng: label.lng },
            className: `gmap-block-badge ${isCurrentQuadra ? 'gmap-block-badge--current' : ''}`,
            html: `<span style="background:${isCurrentQuadra ? '#2563eb' : color}">${escapeHtml(label.text)}</span>`,
            title: `T-${normalizeId(territory.id)} · Quadra ${label.text} (toque para abrir)`,
            clickable: true,
            zIndex: isCurrentQuadra ? 60 : 45,
            onClick: () => handleQuadraClick(territory, label.text, [label.lat, label.lng]),
          }),
        )
      }
    }

    if (!hasFittedInitialBounds.current && allPoints.length > 0) {
      hasFittedInitialBounds.current = true
      fitGoogleMapPoints(maps, map, allPoints, 17)
    }

    return () => {
      infoWindow.close()
      polygonsCreated.forEach((p) => {
        maps.event.clearInstanceListeners(p)
        p.setMap(null)
      })
      overlaysCreated.forEach((o) => o.setMap(null))
    }
  }, [allPoints, detected?.blockName, detected?.territory.id, mappedTerritories, sdk])

  const notice = GoogleMapConfigNotice({ apiKey, loadError, authError })

  return (
    <section className="portal-general-map">
      <div className="portal-gps-bar">
        <div className="portal-gps-bar__status">
          <span className="portal-gps-bar__icon">
            {gps.locating ? <LoaderCircle size={19} className="spin" /> : <Navigation size={19} />}
          </span>
          <div>
            {gps.locating && !gps.position && (
              <>
                <strong>Localizando você pelo GPS…</strong>
                <small>Permita o acesso à localização para identificar sua quadra e rua automaticamente.</small>
              </>
            )}

            {gps.error && !gps.position && (
              <>
                <strong>Localização indisponível</strong>
                <small>{gps.error}</small>
              </>
            )}

            {gps.position && detected && (
              <>
                <strong>
                  Você está no Território {normalizeId(detected.territory.id)} ({detected.territory.name})
                  {detected.blockName && ` · Quadra ${detected.blockName}`}
                </strong>
                <small>
                  {detected.streetName
                    ? `Rua identificada: ${detected.streetName}`
                    : gps.roadName
                      ? `Próximo a ${gps.roadName} · toque para escolher a rua`
                      : 'Toque em abrir ou clique na letra da quadra no mapa'}
                </small>
              </>
            )}

            {gps.position && !detected && (
              <>
                <strong>
                  GPS ativo{gps.roadName ? ` · ${gps.roadName}` : ''}
                </strong>
                <small>
                  {fallbackRoadSuggestions.length > 0
                    ? 'Este território ainda não está desenhado no mapa, mas encontramos sua rua no cadastro:'
                    : `Você não está dentro dos ${mappedTerritories.length} territórios já desenhados no mapa (ou toque em qualquer quadra abaixo).`}
                </small>
              </>
            )}
          </div>
        </div>

        <div className="portal-gps-bar__actions">
          {detected && (
            <button
              type="button"
              className="button button--primary button--small"
              onClick={() =>
                onOpenTarget(
                  detected.territory.id,
                  detected.blockName,
                  detected.streetName,
                  Boolean(detected.streetName),
                )
              }
            >
              {detected.streetName
                ? `Marcar ${detected.streetName}`
                : detected.blockName
                  ? `Abrir Quadra ${detected.blockName}`
                  : `Abrir T-${normalizeId(detected.territory.id)}`}
              <ArrowRight size={16} />
            </button>
          )}

          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => {
              if (gps.position && sdk) {
                sdk.map.panTo({ lat: gps.position[0], lng: gps.position[1] })
                sdk.map.setZoom(Math.max(sdk.map.getZoom(), 17))
              } else {
                gps.refresh()
              }
            }}
          >
            <LocateFixed size={16} /> Centralizar em mim
          </button>
        </div>
      </div>

      {fallbackRoadSuggestions.length > 0 && (
        <div className="portal-road-suggestions">
          {fallbackRoadSuggestions.map((item, index) => (
            <button
              key={`${item.territory.id}-${item.blockName}-${index}`}
              type="button"
              className="button button--secondary button--small"
              onClick={() => onOpenTarget(item.territory.id, item.blockName, item.streetName, true)}
            >
              T-{normalizeId(item.territory.id)} · Quadra {item.blockName} · {item.streetName}
            </button>
          ))}
        </div>
      )}

      <div className="map-frame map-frame--general">
        {notice ?? <div ref={containerRef} className="leaflet-map" />}
      </div>

      <p className="portal-general-map__hint">
        {mappedTerritories.length} de {territories.length} territórios já desenhados no mapa geral. Use o botão <strong>Satélite</strong> do Google Maps para ver as casas, ou toque na letra de uma quadra para abrir direto na sua rua.
      </p>
    </section>
  )
}
