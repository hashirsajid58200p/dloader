export default [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'bench/**',
      'companion/**',
      'website/**',
      'background.js',
      'content.js',
      'page-hook.js',
      'popup.js',
      'manager.js',
      'offscreen.js',
      'mediabunny.worker.js'
    ]
  },
  {
    files: ['src/**/*.js', 'scripts/**/*.mjs', 'tools/**/*.mjs', 'tests/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module'
    },
    rules: {
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-debugger': 'error',
      'no-var': 'error',
      'eqeqeq': ['error', 'always', { null: 'ignore' }],
      'no-restricted-syntax': [
        'error',
        {
          selector: "AssignmentExpression[left.property.name='innerHTML']",
          message: 'Direct innerHTML assignment is banned. Use textContent and createElement/createElementNS.'
        },
        {
          selector: "AssignmentExpression[left.property.name='outerHTML']",
          message: 'Direct outerHTML assignment is banned. Use DOM APIs instead.'
        },
        {
          selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
          message: 'insertAdjacentHTML is banned. Use textContent and createElement/createElementNS.'
        },
        {
          selector: "CallExpression[callee.object.name='document'][callee.property.name='write']",
          message: 'document.write is banned.'
        }
      ]
    }
  }
];
