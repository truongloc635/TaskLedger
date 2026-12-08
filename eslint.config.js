import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    ignores: [
      '**/node_modules/**',
      'docs/**',
      'client/dist/**',
      'contracts/artifacts/**',
      'contracts/cache/**',
      'contracts/coverage/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node } },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      // Cấm ghép chuỗi SQL bằng template string (trừ thư mục vulnerable của chế độ demo)
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'TemplateLiteral[expressions.length>0] > TemplateElement[value.raw=/\\b(SELECT|INSERT|UPDATE|DELETE)\\b/i]',
          message: 'Cấm ghép chuỗi SQL. Dùng câu truy vấn tham số hóa với dấu ? (xem database/README.md).',
        },
      ],
    },
  },
  { files: ['server/src/ws/vulnerable/**'], rules: { 'no-restricted-syntax': 'off' } },
  {
    files: ['contracts/**/*.{js,cjs}'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node, ...globals.mocha } },
  },
  {
    files: ['client/**/*.{js,jsx}'],
    plugins: { react, 'react-hooks': reactHooks },
    languageOptions: { globals: { ...globals.browser }, parserOptions: { ecmaFeatures: { jsx: true } } },
    settings: { react: { version: '18.3' } },
    rules: {
      ...react.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      'react/no-danger': 'error',
    },
  },
  { files: ['client/src/components/VulnerableMessage.jsx'], rules: { 'react/no-danger': 'off' } },
];
