import js from '@eslint/js';
import jsdoc from 'eslint-plugin-jsdoc';
import globals from 'globals';

const jsdocRules = {
  'jsdoc/require-jsdoc': ['warn', {
    publicOnly: true,
    require: { FunctionDeclaration: true },
    contexts: [
      'ExportNamedDeclaration > FunctionDeclaration',
      'ExportDefaultDeclaration > FunctionDeclaration',
    ],
  }],
  'jsdoc/require-description': 'warn',
};

export default [
  { ignores: ['admin-dist/**', 'node_modules/**'] },
  js.configs.recommended,
  {
    files: ['server/**/*.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: globals.node },
    plugins: { jsdoc },
    rules: {
      ...jsdocRules,
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: [
      'server/shop/pages.js',
      'server/shop/fragments.js',
      'server/shop/storefront.js',
      'server/shop/account.js',
      'server/shop/cart.js',
    ],
    rules: {
      'no-restricted-syntax': ['error',
        {
          selector: 'Literal[value=/[æøåÆØÅ]|\\b(?:handlekurv(?:en)?|kassen?|bestill\\w*|betal\\w*|levering|frakt|gavekort\\w*|rabatt\\w*|antall|oppdater|fjern|totalt|delsum|takk|ordrenummer|velg|ledige|omtale\\w*|tilbake|abonnement\\w*|avbestill\\w*|skriv|ingen|ikke)\\b/i]',
          message: 'Storefront text belongs in server/i18n/storefront.nb.json',
        },
        {
          selector: 'TemplateElement[value.raw=/[æøåÆØÅ]|\\b(?:handlekurv(?:en)?|kassen?|bestill\\w*|betal\\w*|levering|frakt|gavekort\\w*|rabatt\\w*|antall|oppdater|fjern|totalt|delsum|takk|ordrenummer|velg|ledige|omtale\\w*|tilbake|abonnement\\w*|avbestill\\w*|skriv|ingen|ikke)\\b/i]',
          message: 'Storefront text belongs in server/i18n/storefront.nb.json',
        },
      ],
    },
  },
  {
    files: ['client/**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: globals.browser,
    },
    plugins: { jsdoc },
    rules: {
      ...jsdocRules,
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
];
