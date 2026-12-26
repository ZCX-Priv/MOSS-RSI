// eslint.config.mjs
// 根级统一 ESLint 配置：只负责可自动修复的风格与类型导入约束，不启用会引入大量业务告警的规则集。

import simpleImportSort from 'eslint-plugin-simple-import-sort';
import tseslint from 'typescript-eslint';

const ignores = [
  '**/node_modules/**',
  'dist/**',
  'electron-dist/**',
  'release/**',
  'build/**',
  'UI/WebUI/dev-dist/**',
  'UI/WebUI/public/draco/**',
  'UI/WebUI/public/libarchive/**',
  'UI/WebUI/public/spessasynth/**',
  'UI/WebUI/public/soundfonts/**',
  'UI/WebUI/src/styles/shadcn-tailwind.css',
  'UI/TUI/.cache/**',
  'UI/TUI/dist/**',
  '.cache/**',
  '.moss/**',
  '.trae/**',
  '.qoder/**',
  '.codebuddy/**',
  '.screenshots/**',
  '研究/**',
  'prd/**',
  '__system__/**',
  'tmp/**',
  'agent/**',
  'skills/**',
  'docs/**',
];

export default [
  { ignores },
  {
    files: ['**/*.{js,mjs,cjs,ts,tsx}'],
    plugins: { 'simple-import-sort': simpleImportSort },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'simple-import-sort/imports': 'error',
    },
  },
  {
    files: ['browser-extension/**/*.js'],
    languageOptions: { sourceType: 'script' },
  },
  {
    files: ['UI/WebUI/compat/polyfills.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'script' },
  },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports',
          fixStyle: 'inline-type-imports',
          disallowTypeAnnotations: false,
        },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-expect-error': 'allow-with-description',
          minimumDescriptionLength: 10,
        },
      ],
    },
  },
];
