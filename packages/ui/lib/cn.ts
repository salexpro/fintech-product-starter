import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// tailwind-merge needs the custom scales from @acme/design-tokens, or it
// reads text-h1 as a text colour and drops it next to text-fg.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: [
        'display',
        'h1',
        'h2',
        'h3',
        'h4',
        'body-lg',
        'body',
        'body-sm',
        'label',
        'caption',
      ],
      radius: ['tag', 'control', 'card', 'overlay', 'pill'],
      shadow: ['card', 'raised', 'overlay'],
      ease: ['standard', 'enter', 'exit'],
    },
  },
})

/** Joins class names and resolves Tailwind conflicts (last one wins). */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
