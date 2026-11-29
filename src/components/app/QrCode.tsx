import { encode } from 'uqr'

export interface QrCodeProps {
  /** What the code holds, such as an otpauth:// address. */
  value: string
  /** What it is, for people who cannot see it. */
  label: string
  /** Width and height in pixels. */
  size?: number
}

/**
 * A QR code as an inline SVG. It is drawn here, in the page: the value
 * is a secret, and it must not go to an image service to be rendered.
 *
 * It is always black on white, in the dark theme too. Cameras read that
 * most reliably, and the white edge is part of the code.
 */
export function QrCode({ value, label, size = 176 }: QrCodeProps) {
  const { size: modules, data } = encode(value, { ecc: 'M', border: 2 })

  // One path for all the dark modules, row by row
  let path = ''
  for (let y = 0; y < modules; y += 1) {
    for (let x = 0; x < modules; x += 1) {
      if (data[y][x]) path += `M${x} ${y}h1v1h-1z`
    }
  }

  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${modules} ${modules}`}
      shapeRendering="crispEdges"
      className="shrink-0 rounded-control"
    >
      <rect width={modules} height={modules} fill="white" />
      <path d={path} fill="black" />
    </svg>
  )
}
