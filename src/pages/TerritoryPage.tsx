import { ArrowLeft, Check, ChevronRight, ExternalLink, Image, Info, Map as MapIcon, MapPinned } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ErrorState, LoadingState } from '../components/AsyncState'
import { MapImageModal } from '../components/MapImageModal'
import { Modal } from '../components/Modal'
import { useToast } from '../contexts/ToastContext'
import { useTerritory } from '../hooks/useTerritories'
import {
  findSiblingBlocksForStreet,
  getHouseStatus,
  houseEntries,
  houseStatusLabel,
  isRestrictedPublicStatus,
  isSpecialBadgeStatus,
  normalizeId,
} from '../lib/territory'
import { setHouseStatus } from '../lib/territoryRepository'
import type { GlobalMapData, HouseStatus, StreetMapData } from '../types'

const GlobalTerritoryMap = lazy(() => import('../components/TerritoryMap').then((module) => ({ default: module.GlobalTerritoryMap })))
const StreetTerritoryMap = lazy(() => import('../components/TerritoryMap').then((module) => ({ default: module.StreetTerritoryMap })))

interface PendingHouse {
  block: string
  street: string
  houseKey: string
  houseLabel: string
  current: HouseStatus
}

export function TerritoryPage() {
  const { id } = useParams()
  const { territory, loading, error } = useTerritory(id)
  const location = useLocation()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [imageOpen, setImageOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  const [mapOpen, setMapOpen] = useState(false)
  const [pendingHouse, setPendingHouse] = useState<PendingHouse>()
  const [saving, setSaving] = useState(false)
  const toast = useToast()
  const blockName = params.get('quadra') ?? ''
  const streetName = params.get('rua') ?? ''
  const segmentParam = Number(params.get('trecho') || '1')
  const segmentIndex = Number.isInteger(segmentParam) && segmentParam > 0 ? segmentParam - 1 : 0

  // Compatibilidade com links no formato /territorio/7#A&Rua%20X
  useEffect(() => {
    if (blockName || !location.hash) return
    const clean = location.hash.replace(/^#/, '')
    if (!clean) return
    const [rawBlock, rawStreet] = clean.split('&')
    try {
      const nextBlock = rawBlock ? decodeURIComponent(rawBlock).trim() : ''
      const nextStreet = rawStreet ? decodeURIComponent(rawStreet).trim() : ''
      if (nextBlock) {
        const nextParams: Record<string, string> = { quadra: nextBlock }
        if (nextStreet) nextParams.rua = nextStreet
        setParams(nextParams, { replace: true })
      }
    } catch {
      // Ignora hash malformado
    }
  }, [blockName, location.hash, setParams])

  const block = useMemo(() => {
    if (!territory || !blockName) return undefined
    return (
      territory.blocks.find((item) => String(item.name) === blockName) ??
      territory.blocks.find((item) => String(item.name).trim().toLocaleLowerCase('pt-BR') === blockName.trim().toLocaleLowerCase('pt-BR'))
    )
  }, [blockName, territory])

  const resolvedBlockName = block ? String(block.name) : blockName

  const street = useMemo(() => {
    if (!block || !streetName) return undefined
    const streets = block.streets ?? []
    const exactMatches = streets.filter((item) => item.name === streetName)
    if (exactMatches.length > 0) {
      return exactMatches[segmentIndex] ?? exactMatches[0]
    }
    const normalizedTarget = streetName.trim().toLocaleLowerCase('pt-BR')
    const fallbackMatches = streets.filter((item) => item.name.trim().toLocaleLowerCase('pt-BR') === normalizedTarget)
    return fallbackMatches[segmentIndex] ?? fallbackMatches[0]
  }, [block, segmentIndex, streetName])

  const resolvedStreetName = street ? street.name : streetName

  const currentHouseEntries = useMemo(() => houseEntries(street?.houses), [street?.houses])

  const siblingBlocks = useMemo(() => {
    if (!territory || !block || !street) return []
    return findSiblingBlocksForStreet(territory, resolvedBlockName, resolvedStreetName)
  }, [block, resolvedBlockName, resolvedStreetName, street, territory])

  function selectBlock(name: string) {
    setMapOpen(false)
    setParams({ quadra: name })
  }

  function selectStreet(name: string, blockOverride?: string, occurrence = 1) {
    setMapOpen(false)
    const next: Record<string, string> = { quadra: blockOverride ?? resolvedBlockName, rua: name }
    if (occurrence > 1) next.trecho = String(occurrence)
    setParams(next)
  }

  async function confirmHouseChange() {
    if (!id || !pendingHouse) return
    setSaving(true)
    try {
      await setHouseStatus(
        id,
        pendingHouse.block,
        pendingHouse.street,
        pendingHouse.houseKey,
        pendingHouse.current === 'DONE' ? null : 'DONE',
      )
      toast(pendingHouse.current === 'DONE' ? 'Casa marcada como pendente.' : 'Casa marcada como visitada.', 'success')
      setPendingHouse(undefined)
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Não foi possível atualizar a casa.', 'error')
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <div className="public-page territory-page"><LoadingState message="Carregando território…" /></div>
  if (error) return <div className="public-page territory-page"><ErrorState message={error} /></div>
  if (!territory) return <div className="public-page territory-page"><main className="empty-state"><MapPinned /><h1>Território não encontrado</h1><Link className="button button--primary" to="/portal">Voltar ao portal</Link></main></div>

  const globalMap = territory.mapData?.global as GlobalMapData | undefined
  const blockMap = resolvedBlockName ? territory.mapData?.[resolvedBlockName] as Record<string, StreetMapData> | undefined : undefined
  const streetMap = resolvedBlockName && resolvedStreetName ? blockMap?.[resolvedStreetName] : undefined

  const streetNameOccurrences = new Map<string, number>()
  const streetNameTotals = new Map<string, number>()
  for (const item of block?.streets ?? []) {
    streetNameTotals.set(item.name, (streetNameTotals.get(item.name) ?? 0) + 1)
  }

  const hasSpecialBadgesOnStreet = currentHouseEntries.some((entry) =>
    isSpecialBadgeStatus(getHouseStatus(territory.status, resolvedBlockName, resolvedStreetName, entry.key)),
  )
  const emphasizeSiblingNotice = currentHouseEntries.length <= 1 && siblingBlocks.some((item) => item.houseCount > currentHouseEntries.length)

  return (
    <div className="public-page public-page--muted territory-page">
      <main className="territory-view">
        <div className="territory-toolbar">
          <button className="button button--ghost button--small" onClick={() => streetName ? setParams(block ? { quadra: resolvedBlockName } : {}) : blockName ? setParams({}) : navigate('/portal')}><ArrowLeft size={17} /> Voltar</button>
          <div>
            <span className="eyebrow">Território {normalizeId(territory.id)}</span>
            <h1>{territory.name}</h1>
            {(blockName || streetName) && <p>{blockName && `Quadra ${resolvedBlockName}`}{streetName && ` · ${resolvedStreetName}`}</p>}
          </div>
          <div className="territory-toolbar__actions">
            <button className="icon-button icon-button--soft" onClick={() => setInfoOpen(true)} title="Informações"><Info /></button>
            <button className="icon-button icon-button--soft" onClick={() => setImageOpen(true)} title="Mapa em imagem"><Image /></button>
          </div>
        </div>

        {!blockName && (
          <section className="territory-content">
            {Boolean(globalMap?.polygons?.length || globalMap?.labels?.length) && (
              <div className="map-toggle-panel">
                <button className="button button--secondary" onClick={() => setMapOpen((value) => !value)}><MapIcon size={18} /> {mapOpen ? 'Ocultar mapa interativo' : 'Abrir mapa interativo'}</button>
                {mapOpen && <Suspense fallback={<LoadingState message="Abrindo mapa…" />}><GlobalTerritoryMap data={globalMap} onBlockSelect={selectBlock} /></Suspense>}
              </div>
            )}
            <div className="section-title"><div><p className="eyebrow">Escolha uma quadra</p><h2>{territory.blocks.length} quadras disponíveis</h2></div></div>
            <div className="block-grid">
              {territory.blocks.map((item, index) => (
                <button key={`${String(item.name)}-${index}`} className="block-card" onClick={() => selectBlock(String(item.name))}>
                  <span>{String(item.name)}</span>
                  <div><small>QUADRA</small><strong>{item.streets?.length ?? 0} ruas</strong></div>
                  <ChevronRight />
                </button>
              ))}
            </div>
          </section>
        )}

        {blockName && !block && (
          <section className="territory-content">
            <div className="inline-alert">
              <Info />
              <span>A quadra <strong>{blockName}</strong> não foi encontrada neste território.</span>
            </div>
            <div style={{ marginTop: 16 }}>
              <button className="button button--secondary" onClick={() => setParams({})}>Ver quadras disponíveis</button>
            </div>
          </section>
        )}

        {blockName && block && !streetName && (
          <section className="territory-content">
            <div className="section-title"><div><p className="eyebrow">Quadra {resolvedBlockName}</p><h2>Escolha uma rua</h2></div></div>
            <div className="street-list">
              {block.streets?.map((item, index) => {
                const entries = houseEntries(item.houses)
                const occurrence = (streetNameOccurrences.get(item.name) ?? 0) + 1
                streetNameOccurrences.set(item.name, occurrence)
                const hasDuplicateStreet = (streetNameTotals.get(item.name) ?? 1) > 1
                const summary =
                  entries.length === 0
                    ? 'Casas ainda não cadastradas'
                    : entries.length === 1
                      ? `1 endereço · ${entries[0].raw}`
                      : `${entries.length} casas · ${entries[0].raw} até ${entries.at(-1)?.raw}`

                return (
                  <article className="street-row" key={`${item.name}-${index}`}>
                    {item.mapLink ? <a href={item.mapLink} target="_blank" rel="noreferrer" className="street-map-link" title="Abrir mapa externo"><MapPinned /></a> : <span className="street-map-link is-muted"><MapPinned /></span>}
                    <button onClick={() => selectStreet(item.name, resolvedBlockName, occurrence)}>
                      <span>
                        <strong>{hasDuplicateStreet ? `${item.name} (Trecho ${occurrence})` : item.name}</strong>
                        <small>{summary}</small>
                      </span>
                      <ChevronRight />
                    </button>
                  </article>
                )
              })}
              {!block.streets?.length && <div className="inline-alert"><Info /> As ruas desta quadra ainda não foram cadastradas.</div>}
            </div>
          </section>
        )}

        {blockName && block && streetName && !street && (
          <section className="territory-content">
            <div className="inline-alert">
              <Info />
              <span>A rua <strong>{streetName}</strong> não foi encontrada na Quadra {resolvedBlockName}.</span>
            </div>
            <div style={{ marginTop: 16 }}>
              <button className="button button--secondary" onClick={() => setParams({ quadra: resolvedBlockName })}>
                Ver ruas da Quadra {resolvedBlockName}
              </button>
            </div>
          </section>
        )}

        {blockName && block && streetName && street && (
          <section className="territory-content">
            <div className="street-actions">
              <div>
                <p className="eyebrow">Casas</p>
                <h2>{currentHouseEntries.length === 1 ? '1 endereço cadastrado' : `${currentHouseEntries.length} endereços cadastrados`}</h2>
              </div>
              <div>
                {street.mapLink && <a className="button button--ghost button--small" href={street.mapLink} target="_blank" rel="noreferrer"><ExternalLink size={16} /> Abrir rota</a>}
                <button className="button button--secondary button--small" onClick={() => setMapOpen((value) => !value)}><MapIcon size={16} /> {mapOpen ? 'Ocultar mapa' : 'Ver mapa'}</button>
              </div>
            </div>
            {mapOpen && <Suspense fallback={<LoadingState message="Abrindo mapa…" />}><StreetTerritoryMap data={streetMap} /></Suspense>}

            {siblingBlocks.length > 0 && (
              <div className={`sibling-street-notice ${emphasizeSiblingNotice ? 'sibling-street-notice--highlight' : ''}`}>
                <div className="sibling-street-notice__text">
                  <Info size={18} />
                  <span>
                    {emphasizeSiblingNotice
                      ? 'Procurando os outros números desta rua? Ela também passa por outra quadra deste território:'
                      : 'Outros trechos desta rua neste território:'}
                  </span>
                </div>
                <div className="sibling-street-notice__links">
                  {siblingBlocks.map((sibling, idx) => (
                    <button
                      key={`${sibling.blockName}-${sibling.streetName}-${idx}`}
                      className="button button--secondary button--small"
                      onClick={() => selectStreet(sibling.streetName, sibling.blockName)}
                    >
                      Quadra {sibling.blockName} ({sibling.houseCount ? `${sibling.houseCount} ${sibling.houseCount === 1 ? 'casa' : 'casas'}` : 'sem nº'})
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="legend">
              <span><i className="legend-pending" /> Pendente</span>
              <span><i className="legend-done" /> Visitada</span>
              <span><i className="legend-dnd" /> Não bater</span>
              {hasSpecialBadgesOnStreet && (
                <>
                  <span><b>JW</b> Testemunha de Jeová</span>
                  <span><b>C</b> Comércio</span>
                  <span><b>T</b> Terreno</span>
                  <span><b>F</b> Fundo</span>
                </>
              )}
            </div>

            <div className="house-grid">
              {currentHouseEntries.map((entry) => {
                const status = getHouseStatus(territory.status, resolvedBlockName, resolvedStreetName, entry.key)
                const statusModifier = status ? status.toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'custom' : 'pending'
                return (
                  <button
                    key={entry.key}
                    className={`house-button house-button--${statusModifier}`}
                    onClick={() => {
                      if (status === 'DND') {
                        toast('Esta casa está marcada como “não bater”.')
                      } else if (isRestrictedPublicStatus(status)) {
                        toast(`Este endereço está marcado como “${houseStatusLabel(status)}” e só pode ser alterado na administração.`)
                      } else {
                        setPendingHouse({
                          block: resolvedBlockName,
                          street: resolvedStreetName,
                          houseKey: entry.key,
                          houseLabel: entry.label,
                          current: status,
                        })
                      }
                    }}
                    title={`${entry.label}: ${houseStatusLabel(status)}`}
                  >
                    {status === 'DONE' && <Check size={18} />}
                    <strong>{isSpecialBadgeStatus(status) ? status : entry.label}</strong>
                    <small>{houseStatusLabel(status)}</small>
                  </button>
                )
              })}
            </div>
            {!currentHouseEntries.length && <div className="inline-alert"><Info /> Os números desta rua ainda não foram cadastrados.</div>}
          </section>
        )}
      </main>

      <MapImageModal territoryId={territory.id} open={imageOpen} onClose={() => setImageOpen(false)} />
      <Modal title="Como usar este território" open={infoOpen} onClose={() => setInfoOpen(false)}>
        <div className="prose">
          <p>Abra uma quadra, escolha a rua e toque no número da casa para marcar ou desmarcar a visita.</p>
          <p>Uma mesma rua pode atravessar mais de uma quadra. Se aparecer apenas uma casa sem número ou poucos endereços, verifique os atalhos para as outras quadras da mesma rua.</p>
          <p>Casas em vermelho estão marcadas como “não bater” e não podem ser alteradas pelo portal público.</p>
        </div>
      </Modal>
      <Modal title={pendingHouse?.current === 'DONE' ? 'Desmarcar esta casa?' : 'Marcar como visitada?'} open={Boolean(pendingHouse)} onClose={() => setPendingHouse(undefined)}>
        <div className="confirm-content"><p>Casa <strong>{pendingHouse?.houseLabel}</strong>, {pendingHouse?.street}.</p><div><button className="button button--ghost" onClick={() => setPendingHouse(undefined)}>Cancelar</button><button className="button button--primary" disabled={saving} onClick={confirmHouseChange}>{saving ? 'Salvando…' : 'Confirmar'}</button></div></div>
      </Modal>
    </div>
  )
}
