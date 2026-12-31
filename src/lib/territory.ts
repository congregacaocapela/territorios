import type { HouseStatus, StreetMapData, Territory } from '../types'

export interface HouseEntry {
  /** Chave única para React e para gravação em `territory.status[quadra][rua][key]` */
  key: string
  /** Rótulo exibido ao usuário no botão da casa */
  label: string
  /** Valor original normalizado do cadastro */
  raw: string
  /** Índice (1-based) desta ocorrência quando há tokens repetidos na mesma rua */
  occurrence: number
  /** Total de vezes que este mesmo token aparece na rua */
  totalOccurrences: number
}

export interface BlockRenameInfo {
  oldName?: string
  newName: string
  streetRenames?: Array<{ oldName: string; newName: string }>
}

const NON_WORKABLE_STATUSES = new Set(['DND', 'F', 'T', 'C', 'JW'])
const SPECIAL_BADGE_STATUSES = new Set(['F', 'T', 'C', 'JW'])

export function normalizeHousesInput(houses?: string) {
  return (houses ?? '')
    .split(/[,;\r\n]+/)
    .map((house) => house.trim())
    .filter(Boolean)
    .join(', ')
}

export function houseNumbers(houses?: string) {
  const items = (houses ?? '')
    .split(/[,;\r\n]+/)
    .map((house) => house.trim())
    .filter(Boolean)

  // No sistema legado, "0" era gravado como marcador de rua ainda sem numeração cadastrada.
  if (items.length > 0 && items.every((item) => item === '0')) {
    return []
  }

  return items
}

export function houseEntries(houses?: string): HouseEntry[] {
  const items = houseNumbers(houses)
  const totals = new Map<string, number>()
  for (const item of items) {
    totals.set(item, (totals.get(item) ?? 0) + 1)
  }

  const seen = new Map<string, number>()
  return items.map((raw) => {
    const occurrence = (seen.get(raw) ?? 0) + 1
    seen.set(raw, occurrence)
    const totalOccurrences = totals.get(raw) ?? 1

    if (totalOccurrences === 1) {
      return { key: raw, label: raw, raw, occurrence: 1, totalOccurrences: 1 }
    }

    // A 1ª ocorrência mantém a chave original para preservar compatibilidade com status já salvos;
    // as demais recebem sufixo determinístico para não marcar/desmarcar todas juntas.
    let key = occurrence === 1 ? raw : `${raw}#${occurrence}`
    if (occurrence > 1 && totals.has(key)) {
      key = `${raw}__dup_${occurrence}`
    }

    return {
      key,
      label: `${raw} (${occurrence})`,
      raw,
      occurrence,
      totalOccurrences,
    }
  })
}

function readNestedDotPath(root: unknown, segments: string[]): unknown {
  let cursor: unknown = root
  for (const segment of segments) {
    if (!cursor || typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  return cursor
}

export function getHouseStatus(
  territoryStatus: Territory['status'],
  blockName: string,
  streetName: string,
  houseKey: string,
): string | null {
  const blockObj = territoryStatus?.[blockName]
  if (!blockObj || typeof blockObj !== 'object') return null

  const directStreet = blockObj[streetName]
  if (directStreet && typeof directStreet === 'object') {
    const directVal = (directStreet as Record<string, unknown>)[houseKey]
    if (typeof directVal === 'string' && directVal) return directVal
    if (directVal === null) return null
  }

  // Fallback para status salvos pelo sistema legado em ruas cujo nome continha ponto ("Av.", "Dr.", "Pref.", etc.)
  if (streetName.includes('.')) {
    const legacyVal = readNestedDotPath(blockObj, [...streetName.split('.'), houseKey])
    if (typeof legacyVal === 'string' && legacyVal) return legacyVal
  }

  return null
}

export function cleanDoneFromStatusTree(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return {}
  const result: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (value === 'DONE' || value === null || value === undefined || value === '') {
      continue
    }
    if (typeof value === 'object' && !Array.isArray(value)) {
      const cleanedChild = cleanDoneFromStatusTree(value)
      if (Object.keys(cleanedChild).length > 0) {
        result[key] = cleanedChild
      }
      continue
    }
    result[key] = value
  }

  return result
}

export function migrateRenamedMaps<T extends Record<string, unknown>>(
  source: T | undefined,
  renames: BlockRenameInfo[],
  skipKeys: Set<string> = new Set(),
): T {
  const next = structuredClone(source ?? ({} as T)) as Record<string, unknown>

  for (const blockInfo of renames) {
    const fromBlock = blockInfo.oldName
    const toBlock = blockInfo.newName

    if (fromBlock && fromBlock !== toBlock && !skipKeys.has(fromBlock) && fromBlock in next) {
      const existingTarget = next[toBlock]
      const movedValue = next[fromBlock]
      if (
        existingTarget &&
        typeof existingTarget === 'object' &&
        !Array.isArray(existingTarget) &&
        movedValue &&
        typeof movedValue === 'object' &&
        !Array.isArray(movedValue)
      ) {
        next[toBlock] = { ...(movedValue as Record<string, unknown>), ...(existingTarget as Record<string, unknown>) }
      } else if (!(toBlock in next)) {
        next[toBlock] = movedValue
      }
      delete next[fromBlock]
    }

    const blockMap = next[toBlock]
    if (blockMap && typeof blockMap === 'object' && !Array.isArray(blockMap) && blockInfo.streetRenames?.length) {
      const streetsRecord = blockMap as Record<string, unknown>
      for (const { oldName, newName } of blockInfo.streetRenames) {
        if (oldName && oldName !== newName && oldName in streetsRecord) {
          const existingStreet = streetsRecord[newName]
          const movedStreet = streetsRecord[oldName]
          if (
            existingStreet &&
            typeof existingStreet === 'object' &&
            !Array.isArray(existingStreet) &&
            movedStreet &&
            typeof movedStreet === 'object' &&
            !Array.isArray(movedStreet)
          ) {
            streetsRecord[newName] = {
              ...(movedStreet as Record<string, unknown>),
              ...(existingStreet as Record<string, unknown>),
            }
          } else if (!(newName in streetsRecord)) {
            streetsRecord[newName] = movedStreet
          }
          delete streetsRecord[oldName]
        }
      }
    }
  }

  return next as T
}

export function isSpecialBadgeStatus(status?: HouseStatus): status is 'F' | 'T' | 'C' | 'JW' {
  return typeof status === 'string' && SPECIAL_BADGE_STATUSES.has(status)
}

export function isRestrictedPublicStatus(status?: HouseStatus) {
  return typeof status === 'string' && NON_WORKABLE_STATUSES.has(status)
}

export function territoryHouseStats(territory: Territory) {
  let total = 0
  let done = 0
  let dnd = 0
  let otherRestricted = 0

  territory.blocks.forEach((block) => {
    const blockName = String(block.name)
    block.streets?.forEach((street) => {
      houseEntries(street.houses).forEach((entry) => {
        total += 1
        const status = getHouseStatus(territory.status, blockName, street.name, entry.key)
        if (status === 'DONE') done += 1
        else if (status === 'DND') dnd += 1
        else if (status && NON_WORKABLE_STATUSES.has(status)) otherRestricted += 1
      })
    })
  })

  const workable = Math.max(0, total - dnd - otherRestricted)
  return {
    total,
    done,
    dnd,
    pending: Math.max(0, workable - done),
    progress: workable ? Math.round((done / workable) * 100) : 0,
  }
}

export function houseStatusLabel(status?: HouseStatus) {
  if (status === 'DONE') return 'Visitada'
  if (status === 'DND') return 'Não bater'
  if (status === 'F') return 'Fundo'
  if (status === 'T') return 'Terreno'
  if (status === 'C') return 'Comércio'
  if (status === 'JW') return 'Testemunha de Jeová'
  if (typeof status === 'string' && status) return status
  return 'Pendente'
}

export function normalizeStreetForMatch(name?: string) {
  return (name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(rua|r|av|avenida|travessa|tv|estrada|rodovia|dr|doutor|pref|prefeito|vereador|prof|professor)\b\.?/g, '')
    .replace(/[^a-z0-9]/g, '')
}

export interface SiblingStreetBlock {
  blockName: string
  streetName: string
  houseCount: number
}

export function findSiblingBlocksForStreet(
  territory: Territory,
  currentBlockName: string,
  streetName: string,
): SiblingStreetBlock[] {
  const targetNorm = normalizeStreetForMatch(streetName)
  if (!targetNorm) return []

  const results: SiblingStreetBlock[] = []
  for (const block of territory.blocks) {
    const bName = String(block.name)
    if (bName === currentBlockName) continue
    for (const street of block.streets ?? []) {
      const sNorm = normalizeStreetForMatch(street.name)
      if (sNorm && sNorm === targetNorm) {
        results.push({
          blockName: bName,
          streetName: street.name,
          houseCount: houseNumbers(street.houses).length,
        })
      }
    }
  }
  return results
}

export function streetMapPoints(data?: StreetMapData): [number, number][] {
  if (!data) return []
  if (Array.isArray(data)) return data.map((point) => [point.lat, point.lng])
  if (data.start && data.end) {
    return [
      [data.start.lat, data.start.lng],
      [data.end.lat, data.end.lng],
    ]
  }
  return []
}

export function formatDateBr(value?: string) {
  if (!value) return '—'
  const [year, month, day] = value.slice(0, 10).split('-')
  return year && month && day ? `${day}/${month}/${year.slice(-2)}` : value
}

export function localIsoDate(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function currentServiceYear(date = new Date()) {
  // O ano de serviço começa em 1º de setembro (ex.: set/2026 a ago/2027 = Ano de Serviço 2027)
  return date.getMonth() >= 8 ? date.getFullYear() + 1 : date.getFullYear()
}

export function normalizeId(id: string | number) {
  return String(id).padStart(2, '0')
}
