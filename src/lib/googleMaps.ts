/* eslint-disable @typescript-eslint/no-explicit-any */

export interface GoogleMapsApi {
  Map: new (element: HTMLElement, options?: Record<string, any>) => any
  Polygon: new (options?: Record<string, any>) => any
  Polyline: new (options?: Record<string, any>) => any
  Circle: new (options?: Record<string, any>) => any
  Marker: new (options?: Record<string, any>) => any
  InfoWindow: new (options?: Record<string, any>) => any
  LatLng: new (lat: number, lng: number) => any
  LatLngBounds: new () => any
  Geocoder: new () => {
    geocode: (
      request: Record<string, any>,
      callback: (results: any[] | null, status: string) => void,
    ) => void
  }
  OverlayView: new () => any
  SymbolPath: { CIRCLE: any }
  event: {
    addListener: (instance: any, eventName: string, handler: (...args: any[]) => void) => { remove: () => void }
    clearInstanceListeners: (instance: any) => void
    trigger: (instance: any, eventName: string, ...args: any[]) => void
  }
}

declare global {
  interface Window {
    google?: { maps?: GoogleMapsApi }
    gm_authFailure?: () => void
    __initGoogleMapsTerritorios?: () => void
  }
}

let loaderPromise: Promise<GoogleMapsApi> | null = null
let authFailureListeners = new Set<() => void>()
let authFailed = false

export function getGoogleMapsApiKey(): string {
  return (import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '').trim()
}

export function onGoogleMapsAuthFailure(listener: () => void): () => void {
  authFailureListeners.add(listener)
  if (authFailed) listener()
  return () => {
    authFailureListeners.delete(listener)
  }
}

export function loadGoogleMaps(): Promise<GoogleMapsApi> {
  const apiKey = getGoogleMapsApiKey()
  if (!apiKey) {
    return Promise.reject(
      new Error('Configure VITE_GOOGLE_MAPS_API_KEY para exibir o Google Maps.'),
    )
  }

  if (typeof window !== 'undefined' && window.google?.maps) {
    return Promise.resolve(window.google.maps)
  }

  if (!loaderPromise) {
    loaderPromise = new Promise<GoogleMapsApi>((resolve, reject) => {
      authFailed = false
      window.gm_authFailure = () => {
        authFailed = true
        authFailureListeners.forEach((cb) => cb())
      }

      const callbackName = '__initGoogleMapsTerritorios'
      window[callbackName] = () => {
        if (window.google?.maps) {
          resolve(window.google.maps)
        } else {
          loaderPromise = null
          reject(new Error('Google Maps carregou sem disponibilizar a API de mapas.'))
        }
      }

      const existing = document.querySelector<HTMLScriptElement>('script[data-google-maps-sdk="true"]')
      if (existing) {
        existing.addEventListener('error', () => {
          loaderPromise = null
          reject(new Error('Falha de rede ao carregar o Google Maps.'))
        })
        return
      }

      const script = document.createElement('script')
      script.dataset.googleMapsSdk = 'true'
      script.async = true
      script.defer = true
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&language=pt-BR&region=BR&callback=${callbackName}`
      script.onerror = () => {
        loaderPromise = null
        reject(new Error('Não foi possível carregar o script do Google Maps. Verifique sua conexão.'))
      }
      document.head.appendChild(script)
    })
  }

  return loaderPromise
}

export interface HtmlOverlayOptions {
  position: { lat: number; lng: number }
  html: string
  className?: string
  zIndex?: number
  clickable?: boolean
  draggable?: boolean
  title?: string
  onClick?: () => void
  onDragEnd?: (pos: { lat: number; lng: number }) => void
}

export interface HtmlOverlayHandle {
  setMap: (map: any | null) => void
  setPosition: (pos: { lat: number; lng: number }) => void
  setHtml: (html: string, className?: string) => void
}

export function createHtmlOverlay(
  maps: GoogleMapsApi,
  map: any,
  options: HtmlOverlayOptions,
): HtmlOverlayHandle {
  class CustomOverlay extends (maps.OverlayView as new () => any) {
    private pos = options.position
    private htmlContent = options.html
    private cssClass = options.className ?? ''
    private container: HTMLDivElement | null = null
    private dragging = false
    private moved = false

    onAdd() {
      const div = document.createElement('div')
      div.style.position = 'absolute'
      div.style.transform = 'translate(-50%, -50%)'
      div.style.zIndex = String(options.zIndex ?? 20)
      div.style.userSelect = 'none'
      if (options.title) div.title = options.title
      if (options.clickable || options.draggable) {
        div.style.cursor = options.draggable ? 'grab' : 'pointer'
      } else {
        div.style.pointerEvents = 'none'
      }
      if (this.cssClass) div.className = this.cssClass
      div.innerHTML = this.htmlContent

      if (options.clickable && !options.draggable) {
        div.addEventListener('click', (event) => {
          event.stopPropagation()
          options.onClick?.()
        })
      }

      if (options.draggable) {
        const onPointerDown = (event: PointerEvent) => {
          event.stopPropagation()
          this.dragging = true
          this.moved = false
          div.style.cursor = 'grabbing'
          div.setPointerCapture(event.pointerId)
          map.setOptions({ draggable: false })
        }

        const onPointerMove = (event: PointerEvent) => {
          if (!this.dragging) return
          event.stopPropagation()
          const projection = this.getProjection()
          const mapDiv = map.getDiv() as HTMLElement
          if (!projection || !mapDiv) return
          const rect = mapDiv.getBoundingClientRect()
          const point = {
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
          }
          // Converte pixel do container para LatLng usando bounds/projeção do OverlayView
          const panes = this.getPanes()
          const paneEl = panes?.overlayMouseTarget as HTMLElement | undefined
          const paneRect = paneEl?.getBoundingClientRect()
          if (paneRect) {
            const divPixel = {
              x: event.clientX - paneRect.left,
              y: event.clientY - paneRect.top,
            }
            const latLng = projection.fromDivPixelToLatLng(divPixel)
            if (latLng) {
              this.moved = true
              this.pos = { lat: latLng.lat(), lng: latLng.lng() }
              this.draw()
              return
            }
          }
          void point
        }

        const onPointerUp = (event: PointerEvent) => {
          if (!this.dragging) return
          event.stopPropagation()
          this.dragging = false
          div.style.cursor = 'grab'
          try {
            div.releasePointerCapture(event.pointerId)
          } catch {
            // Ignora se já liberado
          }
          map.setOptions({ draggable: true })
          if (this.moved) {
            options.onDragEnd?.(this.pos)
          } else {
            options.onClick?.()
          }
        }

        div.addEventListener('pointerdown', onPointerDown)
        div.addEventListener('pointermove', onPointerMove)
        div.addEventListener('pointerup', onPointerUp)
        div.addEventListener('pointercancel', onPointerUp)
      }

      this.container = div
      const panes = this.getPanes()
      const targetPane = options.clickable || options.draggable ? panes.overlayMouseTarget : panes.overlayLayer
      targetPane.appendChild(div)
    }

    draw() {
      if (!this.container) return
      const projection = this.getProjection()
      if (!projection) return
      const point = projection.fromLatLngToDivPixel(new maps.LatLng(this.pos.lat, this.pos.lng))
      if (point) {
        this.container.style.left = `${point.x}px`
        this.container.style.top = `${point.y}px`
      }
    }

    onRemove() {
      if (this.container?.parentNode) {
        this.container.parentNode.removeChild(this.container)
      }
      this.container = null
    }

    updatePosition(next: { lat: number; lng: number }) {
      this.pos = next
      this.draw()
    }

    updateHtml(html: string, className?: string) {
      this.htmlContent = html
      if (className !== undefined) this.cssClass = className
      if (this.container) {
        if (className !== undefined) this.container.className = className
        this.container.innerHTML = html
      }
    }
  }

  const instance = new CustomOverlay()
  instance.setMap(map)

  return {
    setMap: (nextMap) => instance.setMap(nextMap),
    setPosition: (pos) => instance.updatePosition(pos),
    setHtml: (html, className) => instance.updateHtml(html, className),
  }
}

export async function reverseGeocodeWithGoogle(pos: [number, number]): Promise<string | undefined> {
  if (typeof window === 'undefined' || !getGoogleMapsApiKey()) return undefined
  const maps = await loadGoogleMaps()
  const geocoder = new maps.Geocoder()

  return new Promise((resolve) => {
    geocoder.geocode({ location: { lat: pos[0], lng: pos[1] } }, (results, status) => {
      if (status !== 'OK' || !results?.length) {
        resolve(undefined)
        return
      }
      for (const result of results) {
        const routeComp = (result.address_components ?? []).find(
          (comp: { types?: string[]; long_name?: string }) => comp.types?.includes('route'),
        )
        if (routeComp?.long_name && !/^Unnamed Road$/i.test(routeComp.long_name)) {
          resolve(routeComp.long_name)
          return
        }
      }
      resolve(undefined)
    })
  })
}

export async function geocodeAddressWithGoogle(
  query: string,
  biasCenter?: [number, number],
): Promise<{ lat: number; lng: number; formattedAddress?: string } | undefined> {
  const trimmed = query.trim()
  if (!trimmed) return undefined
  const maps = await loadGoogleMaps()
  const geocoder = new maps.Geocoder()

  const request: Record<string, any> = {
    address: trimmed,
    region: 'BR',
  }
  if (biasCenter) {
    const delta = 0.08
    const bounds = new maps.LatLngBounds()
    bounds.extend({ lat: biasCenter[0] - delta, lng: biasCenter[1] - delta })
    bounds.extend({ lat: biasCenter[0] + delta, lng: biasCenter[1] + delta })
    request.bounds = bounds
  }

  const googleResult = await new Promise<{
    result?: { lat: number; lng: number; formattedAddress?: string }
    denied?: boolean
  }>((resolve) => {
    geocoder.geocode(request, (results, status) => {
      if (status === 'REQUEST_DENIED') {
        resolve({ denied: true })
        return
      }
      if (status !== 'OK' || !results?.length) {
        resolve({})
        return
      }
      const loc = results[0].geometry?.location
      if (!loc) {
        resolve({})
        return
      }
      resolve({
        result: {
          lat: typeof loc.lat === 'function' ? loc.lat() : loc.lat,
          lng: typeof loc.lng === 'function' ? loc.lng() : loc.lng,
          formattedAddress: results[0].formatted_address,
        },
      })
    })
  })

  if (googleResult.result) return googleResult.result

  if (googleResult.denied) {
    // Fallback automático caso apenas a Maps JavaScript API (sem a Geocoding API) esteja ativa na chave
    const resp = await fetch(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(trimmed)}&countrycodes=br&limit=1`,
      { headers: { Accept: 'application/json' } },
    )
    if (resp.ok) {
      const items = (await resp.json()) as Array<{ lat?: string; lon?: string; display_name?: string }>
      if (items[0]?.lat && items[0]?.lon) {
        return {
          lat: Number(items[0].lat),
          lng: Number(items[0].lon),
          formattedAddress: items[0].display_name,
        }
      }
    }
  }

  return undefined
}
