import type { Preview } from '@storybook/react-vite'
import { MemoryRouter } from 'react-router'
import '../src/design/styles/base.css'
import '../src/design/styles/dialog.css'
import '@fontsource-variable/dm-sans'
import '../src/design/styles/mobile.css'
import '../src/design/catalog/palette.css'
import '../src/design/catalog/catalog.css'

const preview: Preview = {
  parameters: {
    layout: 'fullscreen',
    options: { storySort: { order: ['Foundations', 'Components', 'Patterns'] } },
  },
  decorators: [
    Story => (
      <MemoryRouter>
        <div id="root">
          <main className="catalog"><Story /></main>
        </div>
      </MemoryRouter>
    ),
  ],
}

export default preview
