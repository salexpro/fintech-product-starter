module.exports = {
  '*.{js,ts,jsx,tsx,json}': (api) => `eslint --fix ${api.filenames.join(' ')}`,
  '*.{md,mdx}': ['prettier --write'],
}
