import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Download,
  Edit3,
  FileSpreadsheet,
  Info,
  ListRestart,
  Map as MapIcon,
  MapPinned,
  Plus,
  RefreshCw,
  Settings2,
  ShieldOff,
  Trash2,
  X,
} from 'lucide-react'
import { lazy, Suspense, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ErrorState, LoadingState } from '../components/AsyncState'
import { Modal } from '../components/Modal'
import { useControlData } from '../contexts/ControlDataContext'
import { useToast } from '../contexts/ToastContext'
import { useTerritories } from '../hooks/useTerritories'
import { csvCell, downloadText } from '../lib/downloads'
import { hasTerritoryMapData } from '../lib/geo'
import {
  getHouseStatus,
  houseEntries,
  houseStatusLabel,
  normalizeHousesInput,
  normalizeId,
  territoryHouseStats,
} from '../lib/territory'
import {
  createTerritory,
  deleteTerritory,
  resetTerritoryProgress,
  saveTerritoryCore,
  setHouseStatus,
  swapTerritories,
  type BlockRenameInfo,
} from '../lib/territoryRepository'
import type { ControlTerritory, Street, Territory, TerritoryBlock } from '../types'

const TerritoryMapEditorModal = lazy(() =>
  import('../components/TerritoryMapEditorModal').then((module) => ({ default: module.TerritoryMapEditorModal })),
)

interface EditableStreet extends Street {
  originalName?: string
}

interface EditableBlock {
  name: string
  originalName?: string
  streets: EditableStreet[]
}

interface EditableTerritory {
  id: string
  name: string
  blocks: EditableBlock[]
}

function parseIds(input: string, available: string[]) {
  if (!input.trim()) return available
  const ids = new Set<string>()
  input.split(',').forEach((part) => {
    const value = part.trim()
    if (value.includes('-')) {
      const [start, end] = value.split('-').map(Number)
      if (Number.isFinite(start) && Number.isFinite(end)) {
        for (let id = start; id <= end; id += 1) ids.add(String(id))
      }
    } else if (value) ids.add(String(Number(value)))
  })
  return [...ids].filter((id) => available.includes(id))
}

function toEditableTerritory(territory: Territory): EditableTerritory {
  return {
    id: territory.id,
    name: territory.name,
    blocks: territory.blocks.map((block) => ({
      name: String(block.name),
      originalName: String(block.name),
      streets: (block.streets ?? []).map((street) => ({
        name: street.name,
        originalName: street.name,
        houses: normalizeHousesInput(street.houses),
        mapLink: street.mapLink ?? '',
      })),
    })),
  }
}

function buildControlTerritoryList(territories: Territory[]): ControlTerritory[] {
  return territories
    .map((territory) => ({
      id: Number(territory.id),
      blocks: territory.blocks.map((block) => String(block.name).trim()).filter(Boolean),
    }))
    .filter((item) => Number.isFinite(item.id) && item.id > 0)
    .sort((a, b) => a.id - b.id)
}

export function ManagementPage() {
  const { territories, loading, error } = useTerritories()
  const controlData = useControlData()
  const toast = useToast()
  const [editItem, setEditItem] = useState<EditableTerritory>()
  const [mapEditId, setMapEditId] = useState<string>()
  const [detailId, setDetailId] = useState<string>()
  const [manageOpen, setManageOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [selection, setSelection] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'DONE' | 'DND' | 'EMPTY'>('all')
  const [busy, setBusy] = useState(false)

  const detailItem = useMemo(
    () => (detailId ? territories.find((item) => item.id === detailId) : undefined),
    [detailId, territories],
  )

  const mapEditItem = useMemo(
    () => (mapEditId ? territories.find((item) => item.id === mapEditId) : undefined),
    [mapEditId, territories],
  )

  const expectedControlList = useMemo(() => buildControlTerritoryList(territories), [territories])

  const hasControlMismatch = useMemo(() => {
    if (loading || controlData.loading || !territories.length) return false
    if (controlData.territories.length !== expectedControlList.length) return true
    const currentById = new Map(controlData.territories.map((item) => [item.id, item.blocks]))
    return expectedControlList.some((expected) => {
      const currentBlocks = currentById.get(expected.id)
      if (!currentBlocks || currentBlocks.length !== expected.blocks.length) return true
      return expected.blocks.some((block, index) => currentBlocks[index] !== block)
    })
  }, [controlData.loading, controlData.territories, expectedControlList, loading, territories.length])

  const totals = useMemo(() => territories.reduce((acc, territory) => {
    const stats = territoryHouseStats(territory)
    acc.houses += stats.total
    acc.done += stats.done
    acc.dnd += stats.dnd
    return acc
  }, { houses: 0, done: 0, dnd: 0 }), [territories])

  async function syncControlPanelTerritories(nextList: ControlTerritory[], showFeedback = false) {
    try {
      const nextStatus = structuredClone(controlData.mainState.status)
      let statusChanged = false

      // Migra chaves legadas como "QUADRAS: A" -> "A" caso existam no mainState.status
      for (const item of nextList) {
        const current = nextStatus[String(item.id)]
        if (!current) continue
        for (const key of Object.keys(current)) {
          const cleaned = key.replace(/^QUADRAS:\s*/i, '').trim()
          if (cleaned !== key && item.blocks.includes(cleaned)) {
            if (!(cleaned in current)) current[cleaned] = current[key]
            delete current[key]
            statusChanged = true
          }
        }
      }

      await controlData.saveTerritories(nextList)
      if (statusChanged) {
        await controlData.saveMainState({ ...controlData.mainState, status: nextStatus })
      }
      if (showFeedback) {
        toast('Quadras sincronizadas com o painel de controle.', 'success')
      }
    } catch (reason) {
      if (showFeedback) {
        toast(reason instanceof Error ? reason.message : 'Não foi possível sincronizar o painel.', 'error')
      }
    }
  }

  async function saveEdit() {
    if (!editItem) return
    const name = editItem.name.trim()
    if (!name) return toast('Informe o nome do território.', 'error')

    const nonEmptyBlocks = editItem.blocks
      .map((block) => ({
        name: String(block.name).trim(),
        originalName: block.originalName,
        streets: (block.streets ?? [])
          .map((street) => ({
            name: street.name.trim(),
            originalName: street.originalName,
            houses: normalizeHousesInput(street.houses),
            mapLink: street.mapLink?.trim() ?? '',
          }))
          .filter((street) => street.name),
      }))
      .filter((block) => block.name)

    const seenBlocks = new Set<string>()
    for (const block of nonEmptyBlocks) {
      const blockKey = block.name.toLocaleLowerCase('pt-BR')
      if (seenBlocks.has(blockKey)) {
        return toast(`A quadra “${block.name}” está duplicada neste território.`, 'error')
      }
      seenBlocks.add(blockKey)

      const seenStreets = new Set<string>()
      for (const street of block.streets) {
        const streetKey = street.name.toLocaleLowerCase('pt-BR')
        if (seenStreets.has(streetKey)) {
          return toast(
            `A rua “${street.name}” está repetida dentro da Quadra ${block.name}. Junte os números ou diferencie o nome (ex.: Trecho 2).`,
            'error',
          )
        }
        seenStreets.add(streetKey)
      }
    }

    const blocks: TerritoryBlock[] = nonEmptyBlocks.map((block) => ({
      name: block.name,
      streets: block.streets.map((street) => ({
        name: street.name,
        houses: street.houses,
        mapLink: street.mapLink,
      })),
    }))

    const renames: BlockRenameInfo[] = nonEmptyBlocks.map((block) => ({
      oldName: block.originalName,
      newName: block.name,
      streetRenames: block.streets
        .filter((street): street is typeof street & { originalName: string } => Boolean(street.originalName))
        .map((street) => ({ oldName: street.originalName, newName: street.name })),
    }))

    setBusy(true)
    try {
      await saveTerritoryCore(editItem.id, name, blocks, renames)
      const updatedTerritories = territories.map((item) =>
        item.id === editItem.id ? { ...item, name, blocks } : item,
      )
      await syncControlPanelTerritories(buildControlTerritoryList(updatedTerritories))
      toast('Território atualizado.', 'success')
      setEditItem(undefined)
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Erro ao salvar.', 'error')
    } finally {
      setBusy(false)
    }
  }

  async function addTerritory() {
    if (!newName.trim()) return
    const maxId = territories.reduce((max, item) => Math.max(max, Number(item.id)), 0)
    const nextId = String(maxId + 1)
    setBusy(true)
    try {
      await createTerritory(nextId, newName.trim())
      const nextTerritories: Territory[] = [...territories, { id: nextId, name: newName.trim(), blocks: [], status: {} }]
      await syncControlPanelTerritories(buildControlTerritoryList(nextTerritories))
      setNewName('')
      setAddOpen(false)
      toast(`Território ${nextId} criado.`, 'success')
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Erro ao criar território.', 'error')
    } finally {
      setBusy(false)
    }
  }

  async function removeTerritory(item: Territory) {
    if (!window.confirm(`Excluir o território ${item.id} – ${item.name}? Essa ação remove o documento do Firestore.`)) return
    try {
      await deleteTerritory(item.id)
      const remaining = territories.filter((territory) => territory.id !== item.id)
      await syncControlPanelTerritories(buildControlTerritoryList(remaining))
      toast('Território excluído.', 'success')
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Erro ao excluir.', 'error')
    }
  }

  async function moveTerritory(index: number, direction: -1 | 1) {
    const target = territories[index + direction]
    if (!target) return
    try {
      const first = territories[index]
      await swapTerritories(first.id, target.id)
      const swapped = territories.map((item) => {
        if (item.id === first.id) return { ...target, id: first.id }
        if (item.id === target.id) return { ...first, id: target.id }
        return item
      })
      await syncControlPanelTerritories(buildControlTerritoryList(swapped))
      toast('Ordem atualizada.', 'success')
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Erro ao reordenar.', 'error')
    }
  }

  async function toggleDnd(territory: Territory, block: string, street: string, houseKey: string) {
    const current = getHouseStatus(territory.status, block, street, houseKey)
    try {
      await setHouseStatus(territory.id, block, street, houseKey, current === 'DND' ? null : 'DND')
      toast(current === 'DND' ? 'Restrição removida.' : 'Casa marcada como “não bater”.', 'success')
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Erro ao atualizar.', 'error')
    }
  }

  function reportRows() {
    const ids = parseIds(selection, territories.map((item) => item.id))
    return territories.filter((item) => ids.includes(item.id)).flatMap((territory) => territory.blocks.flatMap((block) => {
      const blockName = String(block.name)
      return (block.streets ?? []).flatMap((street) => houseEntries(street.houses).map((entry) => {
        const status = getHouseStatus(territory.status, blockName, street.name, entry.key) || 'EMPTY'
        return { territory, blockName, street, house: entry.label, status }
      }))
    })).filter((row) => statusFilter === 'all' || row.status === statusFilter)
  }

  function exportCsv() {
    const header = ['Território ID', 'Nome', 'Quadra', 'Rua', 'Casa', 'Status']
    const rows = reportRows().map((row) => [
      row.territory.id,
      row.territory.name,
      row.blockName,
      row.street.name,
      row.house,
      row.status === 'EMPTY' ? 'Pendente' : houseStatusLabel(row.status),
    ])
    downloadText([header, ...rows].map((row) => row.map(csvCell).join(',')).join('\n'), 'relatorio-casas.csv', 'text/csv;charset=utf-8')
    toast('Planilha gerada.', 'success')
  }

  async function resetSelected() {
    const ids = parseIds(selection, territories.map((item) => item.id))
    if (!ids.length) return toast('Nenhum território selecionado.', 'error')
    setBusy(true)
    try {
      await resetTerritoryProgress(ids)
      setResetOpen(false)
      toast('Casas visitadas foram zeradas; restrições “não bater” foram preservadas.', 'success')
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Erro ao zerar progresso.', 'error')
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <LoadingState message="Carregando gestão…" />
  if (error) return <ErrorState message={error} />

  return (
    <div className="admin-content">
      <section className="admin-heading">
        <div><p className="eyebrow">Gestão de quadras e casas</p><h1>Visão geral dos territórios</h1><p>Dados sincronizados em tempo real com o banco atual.</p></div>
        <div className="admin-heading__actions">
          <button className="button button--ghost" onClick={() => setReportOpen(true)}><FileSpreadsheet size={18} /> Relatórios</button>
          <button className="button button--ghost" onClick={() => setManageOpen(true)}><Settings2 size={18} /> Organizar</button>
          <button className="button button--primary" onClick={() => setAddOpen(true)}><Plus size={18} /> Novo território</button>
        </div>
      </section>

      {hasControlMismatch && (
        <div className="inline-alert inline-alert--warning" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Info size={18} />
            Algumas quadras do Painel de Controle estão desatualizadas em relação ao cadastro de territórios.
          </span>
          <button
            className="button button--secondary button--small"
            disabled={busy}
            onClick={() => syncControlPanelTerritories(expectedControlList, true)}
          >
            <RefreshCw size={15} /> Sincronizar quadras com o painel
          </button>
        </div>
      )}

      <section className="metric-grid">
        <article><span><MapPinned /></span><div><small>TERRITÓRIOS</small><strong>{territories.length}</strong></div></article>
        <article><span><BarChart3 /></span><div><small>CASAS CADASTRADAS</small><strong>{totals.houses}</strong></div></article>
        <article><span><Info /></span><div><small>VISITADAS</small><strong>{totals.done}</strong></div></article>
        <article><span><ShieldOff /></span><div><small>NÃO BATER</small><strong>{totals.dnd}</strong></div></article>
      </section>

      <section className="admin-toolbar"><h2>Todos os territórios</h2><button className="button button--danger-soft button--small" onClick={() => { setSelection(''); setResetOpen(true) }}><ListRestart size={16} /> Zerar progresso</button></section>
      <section className="manage-grid">
        {territories.map((territory) => {
          const stats = territoryHouseStats(territory)
          const hasMap = hasTerritoryMapData(territory)
          return (
            <article className="manage-card" key={territory.id}>
              <div className="manage-card__header">
                <span>{normalizeId(territory.id)}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span className={`status-pill status-pill--${hasMap ? 'done' : 'pending'}`} title={hasMap ? 'Mapa interativo desenhado' : 'Mapa interativo ainda não desenhado'}>
                    {hasMap ? 'Mapa OK' : 'Sem mapa'}
                  </span>
                  <button className="icon-button" onClick={() => setDetailId(territory.id)} title="Restrições Não Bater"><Info size={18} /></button>
                </div>
              </div>
              <h3>{territory.name}</h3>
              <p>{territory.blocks.length} quadras · {stats.total} casas</p>
              <div className="progress-row"><span><i style={{ width: `${stats.progress}%` }} /></span><strong>{stats.progress}%</strong></div>
              <div className="manage-card__stats"><span><b>{stats.done}</b> visitadas</span><span><b>{stats.pending}</b> pendentes</span><span><b>{stats.dnd}</b> não bater</span></div>
              <div className="manage-card__actions manage-card__actions--three">
                <button className="button button--ghost button--small" onClick={() => setEditItem(toEditableTerritory(territory))}><Edit3 size={15} /> Editar</button>
                <button className="button button--ghost button--small" onClick={() => setMapEditId(territory.id)}><MapIcon size={15} /> Mapa</button>
                <Link className="button button--secondary button--small" to={`/territorio/${territory.id}`}>Abrir</Link>
              </div>
            </article>
          )
        })}
      </section>

      {mapEditItem && (
        <Suspense fallback={<LoadingState message="Abrindo editor de mapa…" />}>
          <TerritoryMapEditorModal
            territory={mapEditItem}
            allTerritories={territories}
            open={Boolean(mapEditItem)}
            onClose={() => setMapEditId(undefined)}
          />
        </Suspense>
      )}

      <Modal title={editItem ? `Editar território ${editItem.id}` : 'Editar território'} open={Boolean(editItem)} onClose={() => setEditItem(undefined)}>
        {editItem && <TerritoryEditor territory={editItem} onChange={setEditItem} />}
        <div className="modal-footer"><button className="button button--ghost" onClick={() => setEditItem(undefined)}>Cancelar</button><button className="button button--primary" disabled={busy} onClick={saveEdit}>{busy ? 'Salvando…' : 'Salvar alterações'}</button></div>
      </Modal>

      <Modal title={detailItem ? `Detalhes e restrições — Território ${normalizeId(detailItem.id)}` : 'Detalhes e restrições'} open={Boolean(detailItem)} onClose={() => setDetailId(undefined)}>
        {detailItem && <div className="restriction-list">
          <p>Marque as casas nas quais não se deve bater. Essa informação é preservada ao zerar o progresso.</p>
          {detailItem.blocks.map((block, blockIndex) => {
            const bName = String(block.name)
            return (
              <section key={`${bName}-${blockIndex}`}>
                <h3>Quadra {bName}</h3>
                {block.streets?.map((street, streetIndex) => {
                  const entries = houseEntries(street.houses)
                  return (
                    <div key={`${street.name}-${streetIndex}`}>
                      <strong>{street.name}</strong>
                      <div>
                        {entries.map((entry) => {
                          const isDnd = getHouseStatus(detailItem.status, bName, street.name, entry.key) === 'DND'
                          return (
                            <button
                              key={entry.key}
                              className={isDnd ? 'is-dnd' : ''}
                              onClick={() => toggleDnd(detailItem, bName, street.name, entry.key)}
                            >
                              {entry.label}
                            </button>
                          )
                        })}
                        {!entries.length && <small className="muted">Sem números cadastrados</small>}
                      </div>
                    </div>
                  )
                })}
              </section>
            )
          })}
        </div>}
      </Modal>

      <Modal title="Organizar territórios" open={manageOpen} onClose={() => setManageOpen(false)}>
        <div className="manage-list">{territories.map((territory, index) => <div key={territory.id}><span className="territory-number territory-number--small">{territory.id}</span><strong>{territory.name}</strong><div><button className="icon-button" disabled={index === 0} onClick={() => moveTerritory(index, -1)}><ArrowUp /></button><button className="icon-button" disabled={index === territories.length - 1} onClick={() => moveTerritory(index, 1)}><ArrowDown /></button><button className="icon-button icon-button--danger" onClick={() => removeTerritory(territory)}><Trash2 /></button></div></div>)}</div>
      </Modal>

      <Modal title="Adicionar território" open={addOpen} onClose={() => setAddOpen(false)}>
        <div className="form-stack"><label>Nome do novo território<input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="Ex.: Bairro Novo" autoFocus /></label><p className="form-hint">O próximo número disponível será usado. Depois você poderá cadastrar quadras e ruas.</p></div>
        <div className="modal-footer"><button className="button button--ghost" onClick={() => setAddOpen(false)}>Cancelar</button><button className="button button--primary" disabled={busy || !newName.trim()} onClick={addTerritory}>Criar território</button></div>
      </Modal>

      <Modal title="Relatório de casas" open={reportOpen} onClose={() => setReportOpen(false)}>
        <ReportFilters selection={selection} onSelection={setSelection} status={statusFilter} onStatus={setStatusFilter} />
        <div className="report-preview"><strong>{reportRows().length}</strong><span>casas no resultado</span></div>
        <div className="modal-footer"><button className="button button--ghost" onClick={() => setReportOpen(false)}>Fechar</button><button className="button button--primary" onClick={exportCsv}><Download size={17} /> Baixar CSV</button></div>
      </Modal>

      <Modal title="Zerar casas visitadas" open={resetOpen} onClose={() => setResetOpen(false)}>
        <div className="inline-alert inline-alert--warning"><ListRestart /> Esta ação remove apenas o status “visitada”. Casas “não bater” são mantidas.</div>
        <ReportFilters selection={selection} onSelection={setSelection} hideStatus />
        <div className="modal-footer"><button className="button button--ghost" onClick={() => setResetOpen(false)}>Cancelar</button><button className="button button--danger" disabled={busy} onClick={resetSelected}>{busy ? 'Processando…' : 'Confirmar'}</button></div>
      </Modal>
    </div>
  )
}

function ReportFilters({ selection, onSelection, status = 'all', onStatus, hideStatus }: { selection: string; onSelection: (value: string) => void; status?: string; onStatus?: (value: 'all' | 'DONE' | 'DND' | 'EMPTY') => void; hideStatus?: boolean }) {
  return <div className="form-grid"><label>Territórios<input value={selection} onChange={(event) => onSelection(event.target.value)} placeholder="Todos ou ex.: 1, 3-5, 8" /></label>{!hideStatus && <label>Status<select value={status} onChange={(event) => onStatus?.(event.target.value as 'all' | 'DONE' | 'DND' | 'EMPTY')}><option value="all">Todos</option><option value="DONE">Visitadas</option><option value="EMPTY">Pendentes</option><option value="DND">Não bater</option></select></label>}</div>
}

function TerritoryEditor({ territory, onChange }: { territory: EditableTerritory; onChange: (value: EditableTerritory) => void }) {
  function updateBlock(index: number, block: EditableBlock) {
    const blocks = territory.blocks.map((item, itemIndex) => itemIndex === index ? block : item)
    onChange({ ...territory, blocks })
  }
  function removeBlock(index: number) {
    onChange({ ...territory, blocks: territory.blocks.filter((_, itemIndex) => itemIndex !== index) })
  }
  return <div className="territory-editor">
    <label>Nome<input value={territory.name} onChange={(event) => onChange({ ...territory, name: event.target.value })} /></label>
    <div className="editor-heading"><h3>Quadras e ruas</h3><button className="button button--secondary button--small" onClick={() => onChange({ ...territory, blocks: [...territory.blocks, { name: '', streets: [] }] })}><Plus size={15} /> Quadra</button></div>
    {territory.blocks.map((block, blockIndex) => <section className="block-editor" key={blockIndex}>
      <div className="block-editor__title"><label>Quadra<input value={String(block.name)} onChange={(event) => updateBlock(blockIndex, { ...block, name: event.target.value })} /></label><button className="icon-button icon-button--danger" onClick={() => removeBlock(blockIndex)}><Trash2 /></button></div>
      <div className="street-edit-list">{(block.streets ?? []).map((street, streetIndex) => <div className="street-editor" key={streetIndex}>
        <label>Rua<input value={street.name} onChange={(event) => updateBlock(blockIndex, { ...block, streets: block.streets.map((item, index) => index === streetIndex ? { ...item, name: event.target.value } : item) })} /></label>
        <label>Casas<input value={street.houses ?? ''} onChange={(event) => updateBlock(blockIndex, { ...block, streets: block.streets.map((item, index) => index === streetIndex ? { ...item, houses: event.target.value } : item) })} placeholder="1, 3, 5, S/N 1, S/N 2" /></label>
        <label>Link do mapa<input value={street.mapLink ?? ''} onChange={(event) => updateBlock(blockIndex, { ...block, streets: block.streets.map((item, index) => index === streetIndex ? { ...item, mapLink: event.target.value } : item) })} placeholder="https://…" /></label>
        <button className="icon-button icon-button--danger" onClick={() => updateBlock(blockIndex, { ...block, streets: block.streets.filter((_, index) => index !== streetIndex) })}><X /></button>
      </div>)}</div>
      <button className="text-button" onClick={() => updateBlock(blockIndex, { ...block, streets: [...(block.streets ?? []), { name: '', houses: '', mapLink: '' }] })}><Plus size={15} /> Adicionar rua</button>
    </section>)}
  </div>
}
