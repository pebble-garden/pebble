import { StrictMode, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router'
import './design/styles/base.css'
import './mobile/shell.css'
import './auth/auth.css'
import './features/public/legal.css'
import './features/events/events.css'
import './features/account/account.css'
import './design/styles/dialog.css'
import './features/matchmaking/discover.css'
import './features/connections/connections.css'
import './features/messaging/messaging.css'
import './features/garden/garden-page.css'
import './features/matchmaking/friends-preferences.css'
import './features/matchmaking/search-area-picker.css'
import './features/events/event-picks.css'

export function renderProduct(Product: ComponentType) {
  const router = createBrowserRouter([{ path: "*", Component: Product }])
  createRoot(document.getElementById('root')!).render(
    <StrictMode><RouterProvider router={router} /></StrictMode>,
  )
}
