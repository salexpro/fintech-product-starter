// Scopes follow the product's modules. A commit can name several,
// separated by commas: fix(money,ledger): ...
const scopes = [
  // Repo and tooling
  'repo',
  'deps',
  'ci',
  'tooling',
  'docs',
  'security',
  // Interface
  'ui',
  'a11y',
  'marketing',
  // Platform
  'core',
  'db',
  'api',
  'observability',
  // Money movement
  'money',
  'ledger',
  'audit',
  'outbox',
  'idempotency',
  'transfers',
  'orders',
  // Identity and access
  'auth',
  'step-up',
  'authz',
  // Customers and compliance
  'onboarding',
  'compliance',
  'ops',
  'demo',
]

module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'enhanced-scope-enum': [2, 'always', scopes],
  },
  plugins: [
    {
      rules: {
        'enhanced-scope-enum': (parsed, when = 'always', value = []) => {
          if (!parsed.scope) {
            return [true, '']
          }

          const segments = parsed.scope.split(',')
          const negated = when === 'never'
          const result =
            value.length === 0 ||
            segments.every((scope) => value.includes(scope))

          return [
            negated ? !result : result,
            `scope must ${negated ? 'not ' : ''}be one of [${value.join(', ')}]`,
          ]
        },
      },
    },
  ],
}
