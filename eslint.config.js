import js from '@eslint/js'
import ember from 'eslint-plugin-ember/recommended'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/*.d.ts',
      '**/.venv/**',
      '.claude/**',
      // `pnpm build` of packages/server writes this copy of conformance/.
      'packages/server/conformance/**',
      // The Workbench release kit: a locked copy (scripts/release-kit/lock.json).
      'scripts/release-kit/**',
      // The shared Ember Workbench footer: copies of the kit, written by its script.
      'scripts/workbench-footer/**',
      // The built demo app (pnpm site:demo).
      'site/demo/**',
      // Ruby and Python have their own linters (RuboCop, Ruff).
      'ruby/**',
      'python/**',
      'examples/rewards/rails/**',
      'examples/rewards/django/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      // The type of a message is known only at run time. A map of messages, handlers or projections
      // holds them as `Message<any>`: a handler takes its message as an argument, so a handler of
      // one message is not assignable to a handler of `unknown`, and `tsc` refuses that change.
      // The published types use the same form.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  { ...ember.configs.base, files: ['packages/ember/**/*.{ts,cjs}', 'examples/rewards/app/**/*.ts'] },
  {
    // The rule accepts an import of test-support only below a folder with the name `tests`. The
    // tests of this package are in `test`.
    files: ['packages/ember/test/**/*.ts'],
    rules: { 'ember/no-test-support-import': 'off' },
  },
  {
    // No tsconfig.json includes these files. The rules in use do not need type information.
    files: ['**/*.{js,mjs,cjs}', '**/*.config.ts', 'examples/rewards/app/e2e/**/*.ts'],
    languageOptions: { parserOptions: { projectService: false, project: null } },
  },
  {
    // ember-cli loads addon-main.cjs with require(), so it is CommonJS.
    files: ['packages/ember/addon-main.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { require: 'readonly', module: 'writable', __dirname: 'readonly' },
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['scripts/*.mjs', 'packages/*/scripts/*.mjs', 'packages/*/bin/*.js'],
    languageOptions: {
      globals: { console: 'readonly', fetch: 'readonly', process: 'readonly', URL: 'readonly' },
    },
  },
  {
    // The script of the landing page runs in the browser.
    files: ['site/site.js'],
    languageOptions: {
      globals: { document: 'readonly', window: 'readonly', navigator: 'readonly', setTimeout: 'readonly' },
    },
  },
)
