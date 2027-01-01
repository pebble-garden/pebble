import type { Preview } from '@storybook/react-vite'
import { MemoryRouter } from 'react-router'
import '../src/design/styles/base.css'
import '../src/design/styles/dialog.css'
import '@fontsource-variable/dm-sans'
import '../src/design/styles/mobile.css'
import '../src/design/catalog/palette.css'
import '../src/design/catalog/catalog.css'

const preview: Preview = {
  initialGlobals: { appearance: 'light', shape: 'rounded' },
  globalTypes: {
    appearance: {
      description: 'Preview the proposed graphite palette',
      toolbar: { icon: 'contrast', dynamicTitle: true, items: [
        { value: 'light', title: 'Light' },
        { value: 'graphite', title: 'Graphite' },
      ] },
    },
    shape: {
      description: 'Compare corner radii and typography',
      toolbar: { icon: 'component', dynamicTitle: true, items: [
        { value: 'rounded', title: 'Rounded' },
        { value: 'refined', title: 'Refined' },
      ] },
    },
  },
  parameters: {
    layout: 'fullscreen',
    options: { storySort: { order: ['Foundations', 'Components', 'Patterns'] } },
  },
  decorators: [
    (Story, { globals }) => {
      // Set tokens before the swatch story reads computed values.
      document.documentElement.dataset.appearance = globals.appearance
      document.documentElement.dataset.shape = globals.shape
      return (
        <MemoryRouter>
          <div id="root">
            <main className="catalog"><Story /></main>
          </div>
        </MemoryRouter>
      )
    },
  ],
}

export default preview
