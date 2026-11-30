import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Avatar } from './Avatar'

// A 1 by 1 GIF. The test DOM loads data URLs and no other images, so
// any other src fails.
const PHOTO =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

describe('Avatar', () => {
  it('is named after the person with a photo, without one and when it fails', () => {
    render(
      <>
        <Avatar name="Sam Patel" src={PHOTO} />
        <Avatar name="Jordan Lee" />
        <Avatar name="Riley Chen" src="/missing-avatar.png" />
      </>
    )
    // One name each: the photo and the initials inside do not add one
    expect(screen.getAllByRole('img')).toHaveLength(3)

    const loaded = screen.getByRole('img', { name: 'Sam Patel' })
    expect(loaded.querySelector('img')).toHaveAttribute('src', PHOTO)
    expect(screen.getByRole('img', { name: 'Jordan Lee' })).toHaveTextContent(
      'JL'
    )
    const failed = screen.getByRole('img', { name: 'Riley Chen' })
    expect(failed.querySelector('img')).toBeNull()
    expect(failed).toHaveTextContent('RC')
  })
})
