import type { StorybookConfig } from '@storybook/react-vite'

const config: StorybookConfig = {
  framework: '@storybook/react-vite',
  stories: ['../src/design/**/*.stories.tsx'],
  staticDirs: [{ from: '../public/pebble', to: '/pebble' }],
  core: { disableTelemetry: true },
  async viteFinal(config) {
    // Isolate the catalog from the app's API proxy and hosted environment.
    return { ...config, envDir: false, publicDir: false, server: { ...config.server, proxy: undefined } }
  },
}

export default config
