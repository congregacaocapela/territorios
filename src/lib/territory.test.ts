import { describe, expect, it } from 'vitest'
import {
  cleanDoneFromStatusTree,
  currentServiceYear,
  findSiblingBlocksForStreet,
  formatDateBr,
  getHouseStatus,
  houseEntries,
  houseNumbers,
  houseStatusLabel,
  localIsoDate,
  migrateRenamedMaps,
  normalizeHousesInput,
  normalizeId,
  streetMapPoints,
  territoryHouseStats,
} from './territory'
import type { Territory } from '../types'

describe('territory helpers', () => {
  it('normaliza listas de casas separadas por vírgula, ponto-e-vírgula ou quebra de linha', () => {
    expect(houseNumbers('1, 2, , 4A')).toEqual(['1', '2', '4A'])
    expect(houseNumbers('95,101\n25,31; 45')).toEqual(['95', '101', '25', '31', '45'])
    expect(normalizeHousesInput('95,101\n25, 31')).toBe('95, 101, 25, 31')
  })

  it('trata "0" legado como rua ainda sem numeração cadastrada', () => {
    expect(houseNumbers('0')).toEqual([])
    expect(houseNumbers(' 0 ')).toEqual([])
    expect(houseEntries('0')).toEqual([])
  })

  it('individualiza chaves e rótulos de casas repetidas (ex.: múltiplos S/N na mesma rua)', () => {
    const entries = houseEntries('S/N, 107, S/N, S/N')
    expect(entries.map((item) => ({ key: item.key, label: item.label }))).toEqual([
      { key: 'S/N', label: 'S/N (1)' },
      { key: '107', label: '107' },
      { key: 'S/N#2', label: 'S/N (2)' },
      { key: 'S/N#3', label: 'S/N (3)' },
    ])
  })

  it('lê status diretos e faz fallback seguro para status legados quebrados por ponto no nome da rua', () => {
    const legacyStatus = {
      A: {
        Av: {
          ' Clodomiro Vieira de Campos': {
            '48': 'DONE',
          },
        },
      },
    } as unknown as Territory['status']

    expect(getHouseStatus(legacyStatus, 'A', 'Av. Clodomiro Vieira de Campos', '48')).toBe('DONE')
    expect(getHouseStatus(legacyStatus, 'A', 'Av', ' Clodomiro Vieira de Campos')).toBeNull()
  })

  it('limpa recursivamente status DONE e objetos legados vazios preservando DND e marcações especiais', () => {
    const rawStatus = {
      A: {
        'Rua 1': { '10': 'DONE', '12': 'DND', '14': 'JW', '16': null },
        Av: { ' Clodomiro': { '48': 'DONE' } },
      },
    }
    expect(cleanDoneFromStatusTree(rawStatus)).toEqual({
      A: {
        'Rua 1': { '12': 'DND', '14': 'JW' },
      },
    })
  })

  it('migra status e mapas quando quadras ou ruas são renomeadas', () => {
    const status = {
      A: { 'Rual Noel de Lima': { '10': 'DONE', '12': 'DND' } },
    }
    const migrated = migrateRenamedMaps(status, [
      {
        oldName: 'A',
        newName: 'B',
        streetRenames: [{ oldName: 'Rual Noel de Lima', newName: 'Rua Noel de Lima' }],
      },
    ])
    expect(migrated).toEqual({
      B: { 'Rua Noel de Lima': { '10': 'DONE', '12': 'DND' } },
    })
  })

  it('encontra outras quadras do mesmo território onde a mesma rua continua', () => {
    const territory: Territory = {
      id: '18',
      name: 'Bradesco',
      blocks: [
        { name: 'A', streets: [{ name: 'Rua Professor Castorino Almeida', houses: '5A,5B,13,15' }] },
        { name: 'C', streets: [{ name: 'Rua Prof. Castorino Almeida', houses: 'S/N' }] },
        { name: 'D', streets: [{ name: 'Rua Lucidoro', houses: '0' }] },
      ],
    }

    expect(findSiblingBlocksForStreet(territory, 'C', 'Rua Prof. Castorino Almeida')).toEqual([
      { blockName: 'A', streetName: 'Rua Professor Castorino Almeida', houseCount: 4 },
    ])
  })

  it('calcula o progresso sem contar casas DND, especiais ou placeholder "0" como pendentes', () => {
    const territory: Territory = {
      id: '1',
      name: 'Teste',
      blocks: [
        {
          name: 'A',
          streets: [
            { name: 'Rua 1', houses: '1,2,3,4' },
            { name: 'Rua Sem Numero Cadastrado', houses: '0' },
          ],
        },
      ],
      status: { A: { 'Rua 1': { '1': 'DONE', '2': 'DONE', '3': 'DND' } } },
    }

    expect(territoryHouseStats(territory)).toEqual({
      total: 4,
      done: 2,
      dnd: 1,
      pending: 1,
      progress: 67,
    })
  })

  it('aceita os dois formatos de coordenadas preservados no banco antigo', () => {
    expect(streetMapPoints([{ lat: -23, lng: -46 }, { lat: -24, lng: -47 }])).toEqual([
      [-23, -46],
      [-24, -47],
    ])
    expect(streetMapPoints({ start: { lat: 1, lng: 2 }, end: { lat: 3, lng: 4 } })).toEqual([
      [1, 2],
      [3, 4],
    ])
  })

  it('mantém rótulos, datas locais, ano de serviço e formatos usados pela interface', () => {
    expect(houseStatusLabel('DONE')).toBe('Visitada')
    expect(houseStatusLabel('DND')).toBe('Não bater')
    expect(houseStatusLabel('JW')).toBe('Testemunha de Jeová')
    expect(formatDateBr('2026-09-13')).toBe('13/09/26')
    expect(localIsoDate(new Date(2026, 11, 27, 23, 30))).toBe('2026-12-27')
    expect(currentServiceYear(new Date(2026, 7, 31))).toBe(2026)
    expect(currentServiceYear(new Date(2026, 8, 1))).toBe(2027)
    expect(normalizeId(7)).toBe('07')
  })
})
