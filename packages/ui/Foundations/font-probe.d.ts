// Temporary, with FontProbe.stories.tsx: Vite's asset queries
declare module '*.woff2?inline' {
  const source: string
  export default source
}
declare module '*.woff2?url' {
  const source: string
  export default source
}
