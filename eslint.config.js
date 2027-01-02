import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['**/dist/', '.claude/', '.android-build/', 'Pebble-APKs/', 'frontend/android/**/build/', 'frontend/android/app/src/main/assets/public/'] },

  js.configs.recommended,
  { files: ['scripts/*.mjs'], languageOptions: { globals: globals.node } },
  { files: ['frontend/tests/qa/*.mjs'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
  {
    files: ['backend/src/**/*.ts', 'shared/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{
        group: ['**/frontend/**', '**/backend/**', '**/test/**', '**/tests/**', '@pebble/ui', '@pebble/ui/*'],
        message: 'Keep contracts independent and test helpers outside runtime code.',
      }] }],
    },
  },
  {
    files: ['frontend/src/design/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['**/backend/**', '**/tests/**', '**/platform/**', '**/features/**', '**/auth/**', '**/data/**', '@tanstack/react-query'],
          message: 'Pass presentation data and callbacks into design components from the owning feature.',
        }],
      }],
    },
  },
  {
    files: ['frontend/src/**/*.{ts,tsx}', 'frontend/tests/unit/**/*.{ts,tsx}'],
    ignores: ['frontend/src/design/**'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['**/ui/**', '!@pebble/ui', '!@pebble/ui/*', '**/design/components/**', '**/design/patterns/**', '**/design/icons/**', '**/design/layouts/**', '**/design/brand/**',
            '**/design/index*'],
          message: 'Use the @pebble/ui public entry.',
        }],
      }],
    },
  },
  {
    files: ['frontend/src/**/*.{ts,tsx}'],
    ignores: ['frontend/src/design/**'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: 'ImportDeclaration[source.value=/\\/(backend|tests)\\//]',
        message: 'Client runtime code may import shared contracts, never server code or tests.',
      }],
    },
  },
  ...tseslint.configs.recommended,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs['recommended-latest'].rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
)
