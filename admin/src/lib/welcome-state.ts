// TES-778: the person's first minutes, as the Studio reads and writes them: the server's state (/v1/auth/onboarding,
// src/setup/welcome.ts) and what is open now (the welcome dialog, the tour). Help ("Welcome and tour") and empty states
// open them through openWelcome() and startTour(); components/onboarding/WelcomeHost.tsx renders them.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from './api'
import { create } from '@/components/app/store'
import { WELCOME_TEST_SWITCH, type WelcomeState } from './welcome'

export const welcomeKey = ['welcome-state'] as const

export const welcomeApi = {
  get: () => api<WelcomeState>('/v1/auth/onboarding', { passive: true }),
  update: (body: { welcome?: 'done' | 'skipped'; tour?: 'done' | 'skipped'; agent?: 'connected' | 'skipped'; seen?: string[] }) =>
    api<WelcomeState>('/v1/auth/onboarding', { method: 'PATCH', body }),
  /** Start over: the welcome and the tour show again at the next visit. */
  reset: () => api<WelcomeState>('/v1/auth/onboarding', { method: 'DELETE' }),
  /** A project admin starts a member's welcome over (Settings › Members). */
  resetMember: (pid: string, uid: string) => api(`/v1/projects/${encodeURIComponent(pid)}/members/${encodeURIComponent(uid)}/onboarding`, { method: 'DELETE' }),
}

/** The end-to-end specs keep the welcome away with this switch (e2e/support/fixtures.ts); onboarding.spec.ts turns it off. */
export const welcomeSwitchedOff = () => { try { return localStorage.getItem(WELCOME_TEST_SWITCH) === '1' } catch { return false } }

export function useWelcomeState(enabled = true) {
  return useQuery({ queryKey: welcomeKey, queryFn: welcomeApi.get, enabled, staleTime: 5 * 60_000, retry: false })
}

/** Saves a change and keeps the cache in step; failures stay quiet (the welcome is a helper, never in the way). */
export function useWelcomeUpdate() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: welcomeApi.update, onSuccess: (s) => qc.setQueryData(welcomeKey, s) })
}

/** What is open: the welcome dialog (`replay`: opened from Help, so it does not count as the first visit) and the tour. */
export const welcomeStore = create<{ dialog: null | 'auto' | 'replay'; tour: boolean }>({ dialog: null, tour: false })
export const openWelcome = () => welcomeStore.set({ dialog: 'replay', tour: false })
export const startTour = () => welcomeStore.set({ dialog: null, tour: true })
