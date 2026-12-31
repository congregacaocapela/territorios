import {
  FieldPath,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore'
import { ensureTerritoriesSession, territoriesDb } from './firebase'
import { cleanDoneFromStatusTree, migrateRenamedMaps, type BlockRenameInfo } from './territory'
import type { HouseStatus, Territory, TerritoryBlock, TerritoryMapData } from '../types'

export type { BlockRenameInfo }

export async function setHouseStatus(
  territoryId: string,
  blockName: string,
  streetName: string,
  houseNumber: string,
  status: HouseStatus,
) {
  await ensureTerritoriesSession()
  const reference = doc(territoriesDb, 'territories', territoryId)
  const path = new FieldPath('status', blockName, streetName, houseNumber)
  const legacySegments = streetName.includes('.') ? streetName.split('.') : []

  try {
    if (legacySegments.length > 1) {
      const legacyPath = new FieldPath('status', blockName, ...legacySegments, houseNumber)
      await updateDoc(
        reference,
        path,
        status === null ? deleteField() : status,
        legacyPath,
        deleteField(),
      )
    } else {
      await updateDoc(reference, path, status === null ? deleteField() : status)
    }
  } catch (error) {
    if (status === null) {
      await updateDoc(reference, path, deleteField())
      return
    }
    try {
      await updateDoc(reference, path, status)
    } catch {
      if (error && status !== null) {
        await setDoc(
          reference,
          { status: { [blockName]: { [streetName]: { [houseNumber]: status } } } },
          { merge: true },
        )
      }
    }
  }
}

export async function saveTerritoryCore(
  id: string,
  name: string,
  blocks: TerritoryBlock[],
  renames?: BlockRenameInfo[],
) {
  await ensureTerritoriesSession()
  const reference = doc(territoriesDb, 'territories', id)

  const hasAnyRename = renames?.some(
    (item) =>
      (item.oldName && item.oldName !== item.newName) ||
      item.streetRenames?.some((street) => street.oldName && street.oldName !== street.newName),
  )

  if (hasAnyRename && renames) {
    const snapshot = await getDoc(reference)
    if (snapshot.exists()) {
      const data = snapshot.data()
      const nextStatus = migrateRenamedMaps(
        (data.status ?? {}) as Record<string, unknown>,
        renames,
      ) as Territory['status']
      const nextMapData = migrateRenamedMaps(
        (data.mapData ?? {}) as Record<string, unknown>,
        renames,
        new Set(['global']),
      ) as TerritoryMapData

      await updateDoc(reference, {
        name,
        blocks,
        status: nextStatus ?? {},
        mapData: nextMapData ?? {},
      })
      return
    }
  }

  await setDoc(reference, { name, blocks }, { merge: true })
}

export async function createTerritory(id: string, name: string) {
  await ensureTerritoriesSession()
  await setDoc(doc(territoriesDb, 'territories', id), { name, blocks: [], status: {} })
}

export async function deleteTerritory(id: string) {
  await ensureTerritoriesSession()
  await deleteDoc(doc(territoriesDb, 'territories', id))
}

export async function swapTerritories(firstId: string, secondId: string) {
  await ensureTerritoriesSession()
  const firstRef = doc(territoriesDb, 'territories', firstId)
  const secondRef = doc(territoriesDb, 'territories', secondId)
  const [first, second] = await Promise.all([getDoc(firstRef), getDoc(secondRef)])
  if (!first.exists() || !second.exists()) throw new Error('Um dos territórios não foi encontrado.')
  const batch = writeBatch(territoriesDb)
  batch.set(firstRef, second.data())
  batch.set(secondRef, first.data())
  await batch.commit()
}

export async function resetTerritoryProgress(ids: string[]) {
  await ensureTerritoriesSession()
  const snapshots = await Promise.all(ids.map((id) => getDoc(doc(territoriesDb, 'territories', id))))
  const batch = writeBatch(territoriesDb)

  snapshots.forEach((snapshot) => {
    if (!snapshot.exists()) return
    const cleanedStatus = cleanDoneFromStatusTree(snapshot.data().status ?? {})
    // Usa update com FieldPath('status') para substituir o mapa completo de status
    // (batch.set com merge:true manteria as chaves 'DONE' antigas no Firestore).
    batch.update(snapshot.ref, new FieldPath('status'), cleanedStatus)
  })

  await batch.commit()
}

export async function readAllTerritories(): Promise<Territory[]> {
  await ensureTerritoriesSession()
  const snapshot = await getDocs(collection(territoriesDb, 'territories'))
  return snapshot.docs
    .map((item) => ({ id: item.id, ...item.data() }) as Territory)
    .sort((a, b) => Number(a.id) - Number(b.id))
}
