import App from './App'
import { renderProduct } from '../renderProduct'
import '../features/garden/sky.css'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/manrope'
// The app's look: type, surfaces, spacing and touch, over the layout every product shares.
// Loaded last, and only here; the public web site does not use it.
import '../design/styles/mobile.css'
import './navigation.css'
import '../features/matchmaking/discover.app.css'
import '../features/events/events.app.css'
import '../features/messaging/messaging.app.css'
import '../features/account/profile.app.css'
import '../auth/entry.app.css'

renderProduct(App)
