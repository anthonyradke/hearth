// The browser's version of server.ts. The web app is served by Hearth itself, so there's no address to enter; the
// token is this browser's own (from pairing, see connect.web.tsx). localStorage, not a cookie: cookies are shared by
// every port on a host name, so other apps on the same server would be sent it.
import { create } from 'zustand'

const KEY = 'hearth.token'
// scripts/preview.mjs (development) adds the credentials itself.
const PREVIEW = process.env.EXPO_PUBLIC_HEARTH_PREVIEW === '1'

interface ServerState {
  url: string
  token: string
  ready: boolean
  connected: boolean
  save: (url: string, token: string) => Promise<void>
  disconnect: () => Promise<void>
}

export const clean = (url: string) => url.trim().replace(/\/+$/, '')
export const defaultServer = ''

const saved = () => { try { return window.localStorage.getItem(KEY) ?? '' } catch { return '' } }

export const useServer = create<ServerState>((set) => ({
  url: '',
  token: saved(),
  ready: true,
  connected: PREVIEW || !!saved(),
  save: async (_url, token) => {
    try { window.localStorage.setItem(KEY, token) } catch { /* private window: signed in until it closes */ }
    set({ token, connected: true })
  },
  disconnect: async () => {
    try { window.localStorage.removeItem(KEY); window.localStorage.removeItem('hearth.cache') } catch { /* nothing saved */ }
    set({ token: '', connected: PREVIEW })
    if (!PREVIEW) window.location.replace('/connect') // a fresh page, so nothing it had loaded stays behind
  },
}))

export async function loadServer() {}
