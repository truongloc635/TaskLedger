import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';

// ---- Luật chiều phụ thuộc của server (bản microservice, xem server/src/platform/README.md) ----
//
// Mỗi phần nghiệp vụ (bounded context) có 4 lớp domain, application, infra, present. Phụ thuộc chỉ
// đi từ ngoài vào trong. ESLint kiểm luật này ở mỗi lần lint, để không ai lỡ tay import sai chiều
// (giống chat-system grep tìm appcore import infra).
const SERVER_CONTEXTS = ['identity', 'task', 'ledger'];
const LAYERS = ['domain', 'application', 'infra', 'present'];
// Thư viện của tầng ngoài: domain và application không được biết tới.
const OUTER_PACKAGES = [
  'express',
  'mysql2',
  'mysql2/promise',
  'ws',
  'multer',
  'cookie-parser',
  'jsonwebtoken',
  'argon2',
  'ethers',
];

function importRulesFor(context, layer, { allowOtherContexts = false } = {}) {
  const patterns = [];
  for (const other of SERVER_CONTEXTS.filter(c => c !== context)) {
    if (!allowOtherContexts) {
      patterns.push({
        regex: `(^|/)${other}/`,
        message: `${context}/ không được import thẳng ${other}/. Khai báo port trong ${context}/application/port, cài bằng adapter trong ${context}/infra/inprocess.`,
      });
    } else {
      // Adapter inprocess được gọi sang phần kia, nhưng CHỈ qua cửa ra index.js (GĐ1d), không thò vào
      // lớp bên trong của nó: đổi gì bên trong phần kia thì adapter này không vỡ.
      patterns.push({
        regex: `(^|/)${other}/(domain|application|infra|present|wiring)`,
        message: `Chỉ được import ${other}/index.js, không import lớp bên trong của ${other}/.`,
      });
    }
  }
  if (layer === 'domain' || layer === 'application') {
    patterns.push({
      regex: '(^|/)(infra|present)/',
      message: `Lớp ${layer} không được import infra hay present (phụ thuộc chỉ đi từ ngoài vào trong). Cần dữ liệu thì khai báo port.`,
    });
  }
  if (layer === 'domain') {
    patterns.push({ regex: '(^|/)application/', message: 'Lớp domain không được import application.' });
  }
  const paths =
    layer === 'domain' || layer === 'application'
      ? OUTER_PACKAGES.map(name => ({
          name,
          message: `Lớp ${layer} không được dùng ${name}: việc đó thuộc infra hoặc present.`,
        }))
      : [];
  return { 'no-restricted-imports': ['error', { paths, patterns }] };
}

const serverLayerConfigs = SERVER_CONTEXTS.flatMap(context => [
  ...LAYERS.map(layer => ({
    files: [`server/src/${context}/${layer}/**/*.js`],
    rules: importRulesFor(context, layer),
  })),
  // Adapter gọi sang phần kia trong cùng process: chỗ DUY NHẤT được import chéo (GĐ2 thay bằng HTTP).
  {
    files: [`server/src/${context}/infra/inprocess/**/*.js`],
    rules: importRulesFor(context, 'infra', { allowOtherContexts: true }),
  },
]);

export default [
  {
    ignores: ['**/node_modules/**', 'docs/**', 'client/dist/**'],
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
  { files: ['server/src/task/present/ws/vulnerable/**'], rules: { 'no-restricted-syntax': 'off' } },
  // platform/ dùng chung cho mọi phần nên không được gọi ngược ra ngoài thư mục của nó.
  {
    files: ['server/src/platform/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^\\.\\./',
              message: 'platform/ không được import phần khác của server (nó phải dùng chung được).',
            },
          ],
        },
      ],
    },
  },
  ...serverLayerConfigs,
  // GĐ2: gateway chỉ chuyển tiếp, không được biết nghiệp vụ của phần nào (chỉ dùng platform/).
  {
    files: ['server/src/gateway/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)(identity|task|ledger)/',
              message: 'Gateway không được import code của service. Chỉ dùng platform/ và bảng routes.js.',
            },
          ],
        },
      ],
    },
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
