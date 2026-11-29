module.exports = {
  '*.{js,ts,jsx,tsx,json}': (api) => `eslint --fix ${api.filenames.join(' ')}`,
  '*.{css,scss}': ['stylelint --allow-empty-input'],
  '*.{md,mdx}': ['prettier --write'],
}
