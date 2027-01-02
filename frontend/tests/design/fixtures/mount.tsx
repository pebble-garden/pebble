import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import '@pebble/ui/launch.css'
import './palette.css'
import './catalog.css'
import { Playground, States } from './Button'
import { Profile, Dialog, BottomSheet, Toast } from './Controls'
import { Colors, Typography, SpacingAndSurfaces, Icons } from './Foundations'
import { SearchAndSegments, Calendar, SlidersAndDropdown, MenuAndConfirmation } from './Inputs'
import { SharedActions, Feedback } from './Preview'
import { FoodTab, Mobile } from './Screens'
import { EmptyAndRetry, Loading } from './States'

const fixtures = {
  Playground, States, Profile, Dialog, BottomSheet,
  Toast, Colors, Typography, SpacingAndSurfaces, Icons,
  SearchAndSegments, Calendar, SlidersAndDropdown, MenuAndConfirmation, SharedActions,
  Feedback, Mobile, FoodTab, EmptyAndRetry, Loading,
}
const params = new URLSearchParams(location.search)
document.documentElement.dataset.appearance = params.get('appearance') ?? 'light'
document.documentElement.dataset.shape = params.get('shape') ?? 'rounded'
const Example = fixtures[params.get('case') as keyof typeof fixtures]
createRoot(document.getElementById('root')!).render(
  <MemoryRouter initialEntries={[params.get('path') ?? '/events']}>
    <main className="catalog"><Example /></main>
  </MemoryRouter>,
)
