'use client'

import type { ComponentProps } from 'react'
import * as AvatarPrimitive from '@radix-ui/react-avatar'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'

export const avatarVariants = cva(
  'relative inline-flex shrink-0 overflow-hidden rounded-pill bg-brand-subtle font-medium text-brand-fg select-none',
  {
    variants: {
      size: {
        sm: 'size-6 text-[0.625rem]',
        md: 'size-8 text-caption',
        lg: 'size-12 text-body',
      },
    },
    defaultVariants: {
      size: 'md',
    },
  }
)

/** Up to two initials from a name: "Jordan Lee" becomes "JL". */
export function getInitials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  const first = parts[0]?.[0] ?? ''
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : ''
  return (first + last).toUpperCase()
}

export interface AvatarProps
  extends
    Omit<ComponentProps<typeof AvatarPrimitive.Root>, 'children'>,
    VariantProps<typeof avatarVariants> {
  /**
   * The person's name: the avatar's accessible name and the source of
   * the initials.
   */
  name: string
  src?: string
}

/** A photo, or initials while it loads or when there is none. */
export function Avatar({ name, src, size, className, ...props }: AvatarProps) {
  return (
    <AvatarPrimitive.Root
      // The name sits on the root, which stays while the photo loads,
      // once it has loaded and after it fails. Radix swaps the photo and
      // the initials inside it, and both only show the name.
      role="img"
      aria-label={name}
      className={cn(avatarVariants({ size }), className)}
      {...props}
    >
      {src && (
        <AvatarPrimitive.Image
          src={src}
          alt=""
          className="size-full object-cover"
        />
      )}
      <AvatarPrimitive.Fallback
        aria-hidden
        className="flex size-full items-center justify-center"
      >
        {getInitials(name)}
      </AvatarPrimitive.Fallback>
    </AvatarPrimitive.Root>
  )
}
