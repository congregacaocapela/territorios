/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Check,
  Eye,
  EyeOff,
  LoaderCircle,
  LocateFixed,
  MapPin,
  Pentagon,
  Plus,
  Route,
  Search,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Modal } from './Modal'
import { GoogleMapConfigNotice, fallbackCenter, territoryColor, useGoogleMapInstance } from './TerritoryMap'
import { useToast } from '../contexts/ToastContext'
import { saveTerritoryMapData } from '../hooks/useTerritories'
import { useUserLocation } from '../hooks/useUserLocation'
import { normalizePolygonPoints, territoryPolygons } from '../lib/geo'
import { createHtmlOverlay, geocodeAddressWithGoogle, type HtmlOverlayHandle } from '../lib/googleMaps'
import { normalizeId, streetMapPoints } from '../lib/territory'
import type { GeoPoint, GlobalMapData, MapLabel, StreetMapData, Territory, TerritoryMapData } from '../types'

type EditorMode = 'polygon' | 'labels' | 'streets'

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character] ?? character)
}

function extractInitialPolygons(territory: Territory): GeoPoint[][] {
  const global = territory.mapData?.global as GlobalMapData | undefined
  const parsed = (global?.polygons ?? [])
    .map((poly) => normalizePolygonPoints(poly).map(([lat, lng]) => ({ lat, lng })))
    .filter((pts) => pts.length > 0)
  return parsed.length > 0 ? parsed : [[]]
}

function extractInitialLabels(territory: Territory): MapLabel[] {
  const global = territory.mapData?.global as GlobalMapData | undefined
  return (global?.labels ?? [])
    .filter((lbl) => Number.isFinite(lbl?.lat) && Number.isFinite(lbl?.lng) && String(lbl?.text ?? '').trim())
    .map((lbl) => ({ lat: lbl.lat, lng: lbl.lng, text: String(lbl.text).trim() }))
}

function extractInitialStreets(territory: Territory): Record<string, Record<string, GeoPoint[]>> {
  const out: Record<string, Record<string, GeoPoint[]>> = {}
  const mapData = territory.mapData ?? {}
  for (const [key, val] of Object.entries(mapData)) {
    if (key === 'global' || !val || typeof val !== 'object') continue
    const blockStreets: Record<string, GeoPoint[]> = {}
    for (const [streetName, raw] of Object.entries(val as Record<string, StreetMapData>)) {
      const pts = streetMapPoints(raw).map(([lat, lng]) => ({ lat, lng }))
      if (pts.length > 0) {
        blockStreets[streetName] = pts
      }
    }
    if (Object.keys(blockStreets).length > 0) {
      out[key] = blockStreets
    }
  }
  return out
}

function findBestStartingPoints(territory: Territory, allTerritories: Territory[]): [number, number][] {
  const ownPts: [number, number][] = []
  for (const poly of territoryPolygons(territory)) ownPts.push(...poly)
  const global = territory.mapData?.global as GlobalMapData | undefined
  for (const lbl of global?.labels ?? []) {
    if (Number.isFinite(lbl.lat) && Number.isFinite(lbl.lng)) ownPts.push([lbl.lat, lbl.lng])
  }
  for (const block of territory.blocks) {
    const bMap = territory.mapData?.[String(block.name)] as Record<string, StreetMapData> | undefined
    for (const raw of Object.values(bMap ?? {})) {
      ownPts.push(...streetMapPoints(raw))
    }
  }
  if (ownPts.length > 0) return ownPts

  // Se o território ainda está em branco, centraliza no território vizinho de número mais próximo já desenhado!
  const targetNum = Number(territory.id) || 0
  const mappedNeighbors = allTerritories
    .filter((item) => item.id !== territory.id && territoryPolygons(item).length > 0)
    .sort((a, b) => Math.abs(Number(a.id) - targetNum) - Math.abs(Number(b.id) - targetNum))

  if (mappedNeighbors[0]) {
    return territoryPolygons(mappedNeighbors[0]).flat()
  }

  return []
}

export function TerritoryMapEditorModal({
  territory,
  allTerritories,
  open,
  onClose,
}: {
  territory?: Territory
  allTerritories: Territory[]
  open: boolean
  onClose: () => void
}) {
  if (!open || !territory) return null
  return (
    <Modal
      wide
      open={open}
      onClose={onClose}
      title={`Desenhar mapa — Território ${normalizeId(territory.id)} (${territory.name})`}
    >
      <TerritoryMapEditorInner territory={territory} allTerritories={allTerritories} onClose={onClose} />
    </Modal>
  )
}

function TerritoryMapEditorInner({
  territory,
  allTerritories,
  onClose,
}: {
  territory: Territory
  allTerritories: Territory[]
  onClose: () => void
}) {
  const toast = useToast()
  const gps = useUserLocation(false, false)
  const [gpsActive, setGpsActive] = useState(false)
  const liveGps = useUserLocation(gpsActive, false)

  const [mode, setMode] = useState<EditorMode>('polygon')
  const [polygons, setPolygons] = useState<GeoPoint[][]>(() => extractInitialPolygons(territory))
  const [activePolyIdx, setActivePolyIdx] = useState(0)
  const [labels, setLabels] = useState<MapLabel[]>(() => extractInitialLabels(territory))
  const [streetsMap, setStreetsMap] = useState<Record<string, Record<string, GeoPoint[]>>>(() =>
    extractInitialStreets(territory),
  )

  const blockNames = useMemo(
    () => territory.blocks.map((b) => String(b.name).trim()).filter(Boolean),
    [territory.blocks],
  )

  const [selectedLabelBlock, setSelectedLabelBlock] = useState<string>(() => {
    const initialLabels = extractInitialLabels(territory)
    const placed = new Set(initialLabels.map((l) => l.text.toLocaleLowerCase('pt-BR')))
    return blockNames.find((b) => !placed.has(b.toLocaleLowerCase('pt-BR'))) ?? blockNames[0] ?? 'A'
  })
  const [customLabel, setCustomLabel] = useState('')

  const [selectedStreetBlock, setSelectedStreetBlock] = useState<string>(() => blockNames[0] ?? '')
  const streetsInSelectedBlock = useMemo(() => {
    const found = territory.blocks.find((b) => String(b.name).trim() === selectedStreetBlock)
    return found?.streets ?? []
  }, [selectedStreetBlock, territory.blocks])

  const [selectedStreetName, setSelectedStreetName] = useState<string>(
    () => territory.blocks[0]?.streets?.[0]?.name ?? '',
  )

  useEffect(() => {
    if (!streetsInSelectedBlock.some((s) => s.name === selectedStreetName)) {
      setSelectedStreetName(streetsInSelectedBlock[0]?.name ?? '')
    }
  }, [selectedStreetName, streetsInSelectedBlock])

  const [showNeighbors, setShowNeighbors] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [saving, setSaving] = useState(false)
  const [shapeRevision, setShapeRevision] = useState(0)

  const initialCameraPoints = useMemo(
    () => findBestStartingPoints(territory, allTerritories),
    [allTerritories, territory],
  )

  const { containerRef, sdk, apiKey, loadError, authError } = useGoogleMapInstance(
    initialCameraPoints[0] ?? fallbackCenter,
    17,
    true, // Abre direto no Satélite Híbrido do Google (com nomes de ruas e telhados das casas!)
  )

  const hasInitialFit = useRef(false)
  const gpsMarkerRef = useRef<any>(null)

  // Posiciona câmera inicial
  useEffect(() => {
    if (!sdk || hasInitialFit.current) return
    hasInitialFit.current = true
    const { maps, map } = sdk
    if (initialCameraPoints.length > 1) {
      const bounds = new maps.LatLngBounds()
      initialCameraPoints.forEach(([lat, lng]) => bounds.extend({ lat, lng }))
      map.fitBounds(bounds, 48)
    } else if (initialCameraPoints.length === 1) {
      map.setCenter({ lat: initialCameraPoints[0][0], lng: initialCameraPoints[0][1] })
      map.setZoom(17)
    }
  }, [initialCameraPoints, sdk])

  // Marcador de GPS do admin
  useEffect(() => {
    if (!sdk || !liveGps.position) {
      gpsMarkerRef.current?.setMap(null)
      return
    }
    const { maps, map } = sdk
    const pos = { lat: liveGps.position[0], lng: liveGps.position[1] }
    if (!gpsMarkerRef.current) {
      gpsMarkerRef.current = new maps.Marker({
        position: pos,
        map,
        title: 'Sua localização',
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
      gpsMarkerRef.current.setPosition(pos)
      gpsMarkerRef.current.setMap(map)
    }
  }, [liveGps.position, sdk])

  // Camada de territórios vizinhos (referência visual para encaixar divisas!)
  useEffect(() => {
    if (!sdk || !showNeighbors) return
    const { maps, map } = sdk
    const neighborShapes: any[] = []
    const neighborBadges: HtmlOverlayHandle[] = []

    for (const other of allTerritories) {
      if (other.id === territory.id) continue
      const polys = territoryPolygons(other)
      if (!polys.length) continue

      for (const pts of polys) {
        const poly = new maps.Polygon({
          paths: pts.map(([lat, lng]) => ({ lat, lng })),
          strokeColor: '#cbd5e1',
          strokeOpacity: 0.85,
          strokeWeight: 2,
          fillColor: '#64748b',
          fillOpacity: 0.16,
          clickable: false,
          zIndex: 5,
          map,
        })
        neighborShapes.push(poly)
      }

      const sum = polys[0].reduce((acc, pt) => [acc[0] + pt[0], acc[1] + pt[1]], [0, 0])
      const center = { lat: sum[0] / polys[0].length, lng: sum[1] / polys[0].length }
      neighborBadges.push(
        createHtmlOverlay(maps, map, {
          position: center,
          className: 'map-territory-badge map-territory-badge--neighbor',
          html: `<span>T-${escapeHtml(normalizeId(other.id))}</span>`,
          clickable: false,
          zIndex: 10,
        }),
      )
    }

    return () => {
      neighborShapes.forEach((s) => s.setMap(null))
      neighborBadges.forEach((b) => b.setMap(null))
    }
  }, [allTerritories, sdk, showNeighbors, territory.id])

  // Refs para sincronizar cliques e arrastes nativos do Google Maps sem recriar objetos durante o drag
  const stateRef = useRef({
    mode,
    polygons,
    activePolyIdx,
    labels,
    selectedLabelBlock,
    customLabel,
    streetsMap,
    selectedStreetBlock,
    selectedStreetName,
    blockNames,
  })
  stateRef.current = {
    mode,
    polygons,
    activePolyIdx,
    labels,
    selectedLabelBlock,
    customLabel,
    streetsMap,
    selectedStreetBlock,
    selectedStreetName,
    blockNames,
  }

  // Clique no mapa para adicionar pontos de contorno, posicionar letra da quadra ou traçar rua
  useEffect(() => {
    if (!sdk) return
    const { maps, map } = sdk
    map.setOptions({ draggableCursor: 'crosshair' })

    const clickListener = maps.event.addListener(map, 'click', (event: any) => {
      if (!event?.latLng) return
      const pt: GeoPoint = { lat: event.latLng.lat(), lng: event.latLng.lng() }
      const current = stateRef.current

      if (current.mode === 'polygon') {
        setPolygons((prev) => {
          const next = prev.map((arr) => [...arr])
          if (!next[current.activePolyIdx]) next[current.activePolyIdx] = []
          next[current.activePolyIdx].push(pt)
          return next
        })
        setShapeRevision((r) => r + 1)
      } else if (current.mode === 'labels') {
        const targetText = (current.customLabel.trim() || current.selectedLabelBlock).trim()
        if (!targetText) {
          toast('Escolha ou digite a letra da quadra antes de tocar no mapa.', 'info')
          return
        }
        setLabels((prev) => {
          const existingIdx = prev.findIndex(
            (l) => l.text.toLocaleLowerCase('pt-BR') === targetText.toLocaleLowerCase('pt-BR'),
          )
          const nextLabels =
            existingIdx >= 0
              ? prev.map((item, idx) => (idx === existingIdx ? { ...pt, text: targetText } : item))
              : [...prev, { ...pt, text: targetText }]

          // Avança automaticamente para a próxima quadra ainda não posicionada!
          if (!current.customLabel.trim()) {
            const placedSet = new Set(nextLabels.map((l) => l.text.toLocaleLowerCase('pt-BR')))
            const nextUnplaced = current.blockNames.find((b) => !placedSet.has(b.toLocaleLowerCase('pt-BR')))
            if (nextUnplaced) {
              setSelectedLabelBlock(nextUnplaced)
            }
          }

          return nextLabels
        })
        if (current.customLabel.trim()) setCustomLabel('')
      } else if (current.mode === 'streets') {
        if (!current.selectedStreetBlock || !current.selectedStreetName) {
          toast('Selecione uma quadra e uma rua para desenhar o traçado.', 'info')
          return
        }
        setStreetsMap((prev) => {
          const blockObj = { ...(prev[current.selectedStreetBlock] ?? {}) }
          const pts = [...(blockObj[current.selectedStreetName] ?? []), pt]
          blockObj[current.selectedStreetName] = pts
          return { ...prev, [current.selectedStreetBlock]: blockObj }
        })
        setShapeRevision((r) => r + 1)
      }
    })

    return () => {
      clickListener.remove()
      map.setOptions({ draggableCursor: null })
    }
  }, [sdk, toast])

  // Renderiza polígonos do território sendo editado (com vértices arrastáveis no modo Contorno!)
  useEffect(() => {
    if (!sdk) return
    const { maps, map } = sdk
    const color = territoryColor(territory.id)
    const shapes: any[] = []
    const pathListeners: Array<{ remove: () => void }> = []

    polygons.forEach((pts, idx) => {
      if (pts.length === 0) return
      const isEditingThis = mode === 'polygon' && idx === activePolyIdx

      if (pts.length < 3) {
        // Enquanto tiver 1 ou 2 pontos, mostra linha + marcadores dos pontos iniciais
        if (pts.length === 2) {
          shapes.push(
            new maps.Polyline({
              path: pts,
              strokeColor: color,
              strokeWeight: 3,
              clickable: false,
              zIndex: 30,
              map,
            }),
          )
        }
        pts.forEach((p) => {
          shapes.push(
            new maps.Marker({
              position: p,
              map,
              clickable: false,
              zIndex: 35,
              icon: {
                path: maps.SymbolPath.CIRCLE,
                scale: 6,
                fillColor: '#ffffff',
                fillOpacity: 1,
                strokeColor: color,
                strokeWeight: 3,
              },
            }),
          )
        })
        return
      }

      const poly = new maps.Polygon({
        paths: pts,
        strokeColor: color,
        strokeOpacity: 1,
        strokeWeight: isEditingThis ? 3.5 : 2.5,
        fillColor: color,
        fillOpacity: isEditingThis ? 0.28 : 0.16,
        editable: isEditingThis,
        clickable: mode === 'polygon' && !isEditingThis,
        zIndex: isEditingThis ? 35 : 25,
        map,
      })

      if (mode === 'polygon' && !isEditingThis) {
        pathListeners.push(
          maps.event.addListener(poly, 'click', () => {
            setActivePolyIdx(idx)
            setShapeRevision((r) => r + 1)
          }),
        )
      }

      if (isEditingThis) {
        const path = poly.getPath()
        const syncFromPath = () => {
          const updated: GeoPoint[] = []
          for (let i = 0; i < path.getLength(); i += 1) {
            const ll = path.getAt(i)
            updated.push({ lat: ll.lat(), lng: ll.lng() })
          }
          setPolygons((prev) => prev.map((item, pIdx) => (pIdx === idx ? updated : item)))
        }
        pathListeners.push(maps.event.addListener(path, 'set_at', syncFromPath))
        pathListeners.push(maps.event.addListener(path, 'insert_at', syncFromPath))
        pathListeners.push(maps.event.addListener(path, 'remove_at', syncFromPath))
      }

      shapes.push(poly)
    })

    return () => {
      pathListeners.forEach((l) => l.remove())
      shapes.forEach((s) => s.setMap(null))
    }
    // Recria geometria apenas quando modo, polígono ativo ou shapeRevision muda (evita recriar no meio do arraste de vértice)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePolyIdx, mode, sdk, shapeRevision, territory.id])

  // Renderiza letras das quadras (arrastáveis no modo Quadras!)
  useEffect(() => {
    if (!sdk) return
    const { maps, map } = sdk
    const color = territoryColor(territory.id)
    const overlays: HtmlOverlayHandle[] = labels.map((label, idx) =>
      createHtmlOverlay(maps, map, {
        position: { lat: label.lat, lng: label.lng },
        className: 'gmap-block-badge',
        html: `<span style="background:${color}">${escapeHtml(label.text)}</span>`,
        title: mode === 'labels' ? `Arraste para mover a Quadra ${label.text}` : `Quadra ${label.text}`,
        draggable: mode === 'labels',
        clickable: mode === 'labels',
        zIndex: 60,
        onClick: () => {
          if (mode === 'labels') {
            setSelectedLabelBlock(label.text)
          }
        },
        onDragEnd: (newPos) => {
          setLabels((prev) => prev.map((item, i) => (i === idx ? { ...item, lat: newPos.lat, lng: newPos.lng } : item)))
        },
      }),
    )

    return () => {
      overlays.forEach((ov) => ov.setMap(null))
    }
  }, [labels, mode, sdk, territory.id])

  // Renderiza traçados das ruas (rua selecionada editável em destaque + outras ruas do território em segundo plano)
  useEffect(() => {
    if (!sdk) return
    const { maps, map } = sdk
    const shapes: any[] = []
    const listeners: Array<{ remove: () => void }> = []

    for (const [bName, blockStreets] of Object.entries(streetsMap)) {
      for (const [sName, pts] of Object.entries(blockStreets)) {
        if (!pts.length) continue
        const isCurrentStreet =
          mode === 'streets' && bName === selectedStreetBlock && sName === selectedStreetName

        if (pts.length === 1) {
          if (isCurrentStreet) {
            shapes.push(
              new maps.Marker({
                position: pts[0],
                map,
                clickable: false,
                zIndex: 55,
                icon: {
                  path: maps.SymbolPath.CIRCLE,
                  scale: 6,
                  fillColor: '#ffffff',
                  fillOpacity: 1,
                  strokeColor: '#d85535',
                  strokeWeight: 3,
                },
              }),
            )
          }
          continue
        }

        const line = new maps.Polyline({
          path: pts,
          strokeColor: isCurrentStreet ? '#ef4444' : '#38bdf8',
          strokeOpacity: isCurrentStreet ? 0.96 : 0.65,
          strokeWeight: isCurrentStreet ? 6 : 3.5,
          editable: isCurrentStreet,
          clickable: mode === 'streets' && !isCurrentStreet,
          zIndex: isCurrentStreet ? 55 : 22,
          map,
        })

        if (mode === 'streets' && !isCurrentStreet) {
          listeners.push(
            maps.event.addListener(line, 'click', () => {
              setSelectedStreetBlock(bName)
              setSelectedStreetName(sName)
              setShapeRevision((r) => r + 1)
            }),
          )
        }

        if (isCurrentStreet) {
          const path = line.getPath()
          const syncPath = () => {
            const updated: GeoPoint[] = []
            for (let i = 0; i < path.getLength(); i += 1) {
              const ll = path.getAt(i)
              updated.push({ lat: ll.lat(), lng: ll.lng() })
            }
            setStreetsMap((prev) => ({
              ...prev,
              [bName]: { ...(prev[bName] ?? {}), [sName]: updated },
            }))
          }
          listeners.push(maps.event.addListener(path, 'set_at', syncPath))
          listeners.push(maps.event.addListener(path, 'insert_at', syncPath))
          listeners.push(maps.event.addListener(path, 'remove_at', syncPath))
        }

        shapes.push(line)
      }
    }

    return () => {
      listeners.forEach((l) => l.remove())
      shapes.forEach((s) => s.setMap(null))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, sdk, selectedStreetBlock, selectedStreetName, shapeRevision])

  async function handleSearchPlace(event: FormEvent) {
    event.preventDefault()
    if (!searchQuery.trim() || !sdk) return
    setSearching(true)
    try {
      const q = /capela do alto/i.test(searchQuery) ? searchQuery : `${searchQuery}, Capela do Alto - SP`
      const found = await geocodeAddressWithGoogle(q, fallbackCenter)
      if (!found) {
        toast('Endereço não localizado no Google Maps.', 'info')
        return
      }
      sdk.map.panTo({ lat: found.lat, lng: found.lng })
      sdk.map.setZoom(18)
    } catch {
      toast('Não foi possível pesquisar o endereço. Verifique se a Geocoding API está ativa.', 'error')
    } finally {
      setSearching(false)
    }
  }

  function undoPolygonPoint() {
    setPolygons((prev) =>
      prev.map((pts, idx) => (idx === activePolyIdx ? pts.slice(0, -1) : pts)),
    )
    setShapeRevision((r) => r + 1)
  }

  function clearCurrentPolygon() {
    setPolygons((prev) => {
      if (prev.length <= 1) return [[]]
      return prev.filter((_, idx) => idx !== activePolyIdx)
    })
    setActivePolyIdx(0)
    setShapeRevision((r) => r + 1)
  }

  function addAnotherPolygon() {
    setPolygons((prev) => {
      const next = [...prev, []]
      setActivePolyIdx(next.length - 1)
      return next
    })
    setShapeRevision((r) => r + 1)
  }

  function removeLabel(text: string) {
    setLabels((prev) => prev.filter((item) => item.text !== text))
  }

  function undoStreetPoint() {
    if (!selectedStreetBlock || !selectedStreetName) return
    setStreetsMap((prev) => {
      const blockObj = { ...(prev[selectedStreetBlock] ?? {}) }
      const currentPts = blockObj[selectedStreetName] ?? []
      blockObj[selectedStreetName] = currentPts.slice(0, -1)
      return { ...prev, [selectedStreetBlock]: blockObj }
    })
    setShapeRevision((r) => r + 1)
  }

  function clearCurrentStreet() {
    if (!selectedStreetBlock || !selectedStreetName) return
    setStreetsMap((prev) => {
      const blockObj = { ...(prev[selectedStreetBlock] ?? {}) }
      delete blockObj[selectedStreetName]
      return { ...prev, [selectedStreetBlock]: blockObj }
    })
    setShapeRevision((r) => r + 1)
  }

  async function handleSaveAll() {
    const validPolygons = polygons.filter((pts) => pts.length >= 3)
    const hasIncompletePoly = polygons.some((pts) => pts.length > 0 && pts.length < 3)
    if (hasIncompletePoly) {
      toast('Um contorno precisa de pelo menos 3 pontos (ou limpe os pontos soltos).', 'error')
      return
    }

    const nextMapData: TerritoryMapData = {
      global: {
        polygons: validPolygons.map((points) => ({ points })),
        labels,
      },
    }

    for (const [bName, blockStreets] of Object.entries(streetsMap)) {
      const cleanBlock: Record<string, GeoPoint[]> = {}
      for (const [sName, pts] of Object.entries(blockStreets)) {
        if (pts.length >= 2) {
          cleanBlock[sName] = pts
        }
      }
      if (Object.keys(cleanBlock).length > 0) {
        nextMapData[bName] = cleanBlock
      }
    }

    setSaving(true)
    try {
      await saveTerritoryMapData(territory.id, nextMapData)
      toast(`Mapa do Território ${normalizeId(territory.id)} salvo com sucesso!`, 'success')
      onClose()
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Erro ao salvar o mapa.', 'error')
    } finally {
      setSaving(false)
    }
  }

  const activePolyPoints = polygons[activePolyIdx]?.length ?? 0
  const activeStreetPoints = streetsMap[selectedStreetBlock]?.[selectedStreetName]?.length ?? 0

  const totalStreetsCount = useMemo(
    () => territory.blocks.reduce((sum, b) => sum + (b.streets?.length ?? 0), 0),
    [territory.blocks],
  )
  const drawnStreetsCount = useMemo(() => {
    let count = 0
    for (const block of territory.blocks) {
      const bName = String(block.name).trim()
      for (const street of block.streets ?? []) {
        if ((streetsMap[bName]?.[street.name]?.length ?? 0) >= 2) count += 1
      }
    }
    return count
  }, [streetsMap, territory.blocks])

  const notice = GoogleMapConfigNotice({ apiKey, loadError, authError })
  void gps

  return (
    <div className="map-editor">
      <div className="map-editor__top">
        <div className="mode-tabs" style={{ margin: 0 }}>
          <button type="button" className={mode === 'polygon' ? 'is-active' : ''} onClick={() => setMode('polygon')}>
            <Pentagon size={15} /> 1. Contorno ({polygons.filter((p) => p.length >= 3).length})
          </button>
          <button type="button" className={mode === 'labels' ? 'is-active' : ''} onClick={() => setMode('labels')}>
            <MapPin size={15} /> 2. Quadras ({labels.length}/{blockNames.length})
          </button>
          <button type="button" className={mode === 'streets' ? 'is-active' : ''} onClick={() => setMode('streets')}>
            <Route size={15} /> 3. Ruas ({drawnStreetsCount}/{totalStreetsCount})
          </button>
        </div>

        <form className="map-editor__search" onSubmit={handleSearchPlace}>
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar rua ou local em Capela do Alto…"
          />
          <button type="submit" className="button button--ghost button--small" disabled={searching}>
            {searching ? <LoaderCircle size={15} className="spin" /> : <Search size={15} />}
          </button>
        </form>

        <div className="map-editor__toggles">
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => setShowNeighbors((v) => !v)}
            title="Mostrar ou ocultar o contorno dos outros territórios já desenhados"
          >
            {showNeighbors ? <Eye size={15} /> : <EyeOff size={15} />} Vizinhos
          </button>
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={() => {
              setGpsActive(true)
              if (liveGps.position && sdk) {
                sdk.map.panTo({ lat: liveGps.position[0], lng: liveGps.position[1] })
                sdk.map.setZoom(18)
              } else {
                liveGps.refresh()
              }
            }}
          >
            {liveGps.locating ? <LoaderCircle size={15} className="spin" /> : <LocateFixed size={15} />} GPS
          </button>
        </div>
      </div>

      {mode === 'polygon' && (
        <div className="map-editor__subbar">
          <span>
            Toque nos cantos do território no mapa para desenhar o contorno ({activePolyPoints} {activePolyPoints === 1 ? 'ponto' : 'pontos'}). Depois de 3 pontos, você pode arrastar qualquer canto para ajustar.
          </span>
          <div>
            {polygons.length > 1 &&
              polygons.map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  className={`button ${idx === activePolyIdx ? 'button--primary' : 'button--ghost'} button--small`}
                  onClick={() => {
                    setActivePolyIdx(idx)
                    setShapeRevision((r) => r + 1)
                  }}
                >
                  Área {idx + 1}
                </button>
              ))}
            <button type="button" className="button button--ghost button--small" disabled={!activePolyPoints} onClick={undoPolygonPoint}>
              <Undo2 size={15} /> Desfazer ponto
            </button>
            <button type="button" className="button button--ghost button--small" onClick={addAnotherPolygon}>
              <Plus size={15} /> Outra área
            </button>
            <button type="button" className="button button--danger-soft button--small" disabled={!activePolyPoints && polygons.length <= 1} onClick={clearCurrentPolygon}>
              <Trash2 size={15} /> Limpar contorno
            </button>
          </div>
        </div>
      )}

      {mode === 'labels' && (
        <div className="map-editor__subbar map-editor__subbar--stack">
          <span>
            Selecione a quadra abaixo e toque no mapa onde a letra deve ficar (você também pode arrastar as letras já colocadas):
          </span>
          <div className="map-editor__chips">
            {blockNames.map((bName) => {
              const isPlaced = labels.some((l) => l.text.toLocaleLowerCase('pt-BR') === bName.toLocaleLowerCase('pt-BR'))
              const isSelected = !customLabel.trim() && selectedLabelBlock === bName
              return (
                <span key={bName} className={`editor-chip ${isSelected ? 'is-selected' : ''} ${isPlaced ? 'is-done' : ''}`}>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomLabel('')
                      setSelectedLabelBlock(bName)
                    }}
                  >
                    {isPlaced && <Check size={13} />} Quadra {bName}
                  </button>
                  {isPlaced && (
                    <button type="button" className="editor-chip__remove" title={`Remover Quadra ${bName} do mapa`} onClick={() => removeLabel(bName)}>
                      <X size={13} />
                    </button>
                  )}
                </span>
              )
            })}
            <input
              className="editor-custom-label"
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
              placeholder="Ou digite rótulo…"
            />
          </div>
        </div>
      )}

      {mode === 'streets' && (
        <div className="map-editor__subbar map-editor__subbar--stack">
          {!blockNames.length ? (
            <span>Cadastre primeiro as quadras e ruas deste território em “Editar” para poder traçar as ruas.</span>
          ) : (
            <>
              <div className="map-editor__street-selectors">
                <label>
                  Quadra
                  <select value={selectedStreetBlock} onChange={(e) => setSelectedStreetBlock(e.target.value)}>
                    {blockNames.map((bName) => (
                      <option key={bName} value={bName}>
                        Quadra {bName}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="map-editor__street-select-grow">
                  Rua da Quadra {selectedStreetBlock}
                  <select
                    value={selectedStreetName}
                    onChange={(e) => {
                      setSelectedStreetName(e.target.value)
                      setShapeRevision((r) => r + 1)
                    }}
                  >
                    {streetsInSelectedBlock.map((s, idx) => {
                      const pts = streetsMap[selectedStreetBlock]?.[s.name]?.length ?? 0
                      return (
                        <option key={`${s.name}-${idx}`} value={s.name}>
                          {pts >= 2 ? `✓ ${s.name} (${pts} pts)` : s.name}
                        </option>
                      )
                    })}
                    {!streetsInSelectedBlock.length && <option value="">Nenhuma rua nesta quadra</option>}
                  </select>
                </label>
                <div className="map-editor__street-btns">
                  <button type="button" className="button button--ghost button--small" disabled={!activeStreetPoints} onClick={undoStreetPoint}>
                    <Undo2 size={15} /> Desfazer
                  </button>
                  <button type="button" className="button button--danger-soft button--small" disabled={!activeStreetPoints} onClick={clearCurrentStreet}>
                    <Trash2 size={15} /> Limpar rua
                  </button>
                </div>
              </div>
              <small className="muted">
                Toque ao longo de <strong>{selectedStreetName || 'uma rua'}</strong> no mapa para marcar o trecho desta quadra ({activeStreetPoints} {activeStreetPoints === 1 ? 'ponto' : 'pontos'}). Isso permite ao GPS identificar a rua exata automaticamente.
              </small>
            </>
          )}
        </div>
      )}

      <div className="map-frame map-frame--editor">
        {notice ?? <div ref={containerRef} className="leaflet-map" />}
      </div>

      <div className="modal-footer">
        <button type="button" className="button button--ghost" onClick={onClose}>
          Cancelar
        </button>
        <button type="button" className="button button--primary" disabled={saving || Boolean(notice)} onClick={handleSaveAll}>
          {saving ? 'Salvando mapa…' : 'Salvar mapa do território'}
        </button>
      </div>
    </div>
  )
}
