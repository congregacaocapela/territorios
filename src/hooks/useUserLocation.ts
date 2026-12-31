import { useCallback, useEffect, useRef, useState } from 'react'
import { distanceMeters, reverseGeocodeRoadName } from '../lib/geo'

export interface UserLocationState {
  position?: [number, number]
  accuracy?: number
  roadName?: string
  locating: boolean
  error?: string
  refresh: () => void
}

export function useUserLocation(enabled: boolean, resolveRoad = false): UserLocationState {
  const [position, setPosition] = useState<[number, number]>()
  const [accuracy, setAccuracy] = useState<number>()
  const [roadName, setRoadName] = useState<string>()
  const [locating, setLocating] = useState(false)
  const [error, setError] = useState<string>()
  const [nonce, setNonce] = useState(0)
  const lastGeocodedPos = useRef<[number, number] | undefined>(undefined)

  const refresh = useCallback(() => {
    setError(undefined)
    setNonce((value) => value + 1)
  }, [])

  useEffect(() => {
    if (!enabled) return
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setError('Este dispositivo ou navegador não suporta localização por GPS.')
      setLocating(false)
      return
    }

    setLocating(true)
    setError(undefined)

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setPosition([pos.coords.latitude, pos.coords.longitude])
        setAccuracy(pos.coords.accuracy)
        setLocating(false)
        setError(undefined)
      },
      (err) => {
        setLocating(false)
        if (err.code === err.PERMISSION_DENIED) {
          setError('Permissão de localização negada. Libere o GPS no navegador para ver onde você está.')
        } else if (err.code === err.TIMEOUT) {
          setError('Tempo esgotado ao buscar sinal de GPS.')
        } else {
          setError('Não foi possível obter sua localização atual.')
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 5000,
        timeout: 15000,
      },
    )

    return () => {
      navigator.geolocation.clearWatch(watchId)
    }
  }, [enabled, nonce])

  useEffect(() => {
    if (!enabled || !resolveRoad || !position) return
    if (lastGeocodedPos.current && distanceMeters(position, lastGeocodedPos.current) < 18) {
      return
    }

    const controller = new AbortController()
    lastGeocodedPos.current = position

    reverseGeocodeRoadName(position, controller.signal)
      .then((road) => {
        if (!controller.signal.aborted && road) {
          setRoadName(road)
        }
      })
      .catch(() => undefined)

    return () => controller.abort()
  }, [enabled, position, resolveRoad])

  return { position, accuracy, roadName, locating, error, refresh }
}
