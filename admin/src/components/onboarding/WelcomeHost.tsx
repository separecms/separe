// TES-778: a person's first minutes in a project. Mounted once by the project layout: on the first visit (the server
// says the welcome is due, src/setup/welcome.ts) it opens the welcome dialog; finishing it runs the "what is where"
// tour. Help ("Welcome and tour") opens either again (lib/welcome-state.ts openWelcome, startTour). The dialog and the
// tour are lazy chunks: most visits load neither. Not while seeing the Studio as another user.
import { lazy, Suspense, useEffect, useRef } from 'react'
import { useAuth } from '@/lib/auth'
import { useWelcomeState, welcomeStore, welcomeSwitchedOff } from '@/lib/welcome-state'

const WelcomeDialog = lazy(() => import('./WelcomeDialog'))
const Tour = lazy(() => import('./Tour'))

export function WelcomeHost() {
  const { me } = useAuth()
  const s = welcomeStore.use()
  const signedIn = !!me?.user && !me.seeAs
  const q = useWelcomeState(signedIn)
  const opened = useRef(false)
  const due = signedIn && !!q.data?.due && !welcomeSwitchedOff()
  useEffect(() => {
    if (!due || opened.current) return
    opened.current = true
    if (!welcomeStore.get().dialog && !welcomeStore.get().tour) welcomeStore.set({ dialog: 'auto', tour: false })
  }, [due])
  if (!signedIn) return null
  return (
    <Suspense fallback={null}>
      {s.dialog && <WelcomeDialog mode={s.dialog} />}
      {s.tour && <Tour />}
    </Suspense>
  )
}
