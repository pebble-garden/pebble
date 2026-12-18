import { StrictMode, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router'
import './ui/style.css'
import './ui/account-ui.css'
import './ui/wiring.css'
import './features/matchmaking/friends-preferences.css'
import './features/matchmaking/search-area-picker.css'
import './ui/parity-account.css'
import './ui/parity-public.css'
import './ui/parity-social.css'
import './ui/parity-shell.css'
import './ui/motion.css'
import './features/events/event-picks.css'

export function renderProduct(Product: ComponentType) {
  const router = createBrowserRouter([{ path: "*", Component: Product }])
  createRoot(document.getElementById('root')!).render(
    <StrictMode><RouterProvider router={router} /></StrictMode>,
  )
}
