import { render, screen } from '@testing-library/react'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HERO_FILM, HERO_FILM_CAPTION, HeroFilm } from './HeroFilm'

type Watch = (entries: { isIntersecting: boolean }[]) => void

/** A stand-in for the browser's own watcher, which the test turns. */
function watchers() {
  const seen: Watch[] = []
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(watch: Watch) {
        seen.push(watch)
      }
      observe() {}
      disconnect() {}
    }
  )
  return seen
}

const lessMotion = (asked: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: asked && query.includes('prefers-reduced-motion'),
  }))

function film() {
  render(<HeroFilm />)
  const video = screen.getByLabelText<HTMLVideoElement>('The demo at work')
  const play = vi.spyOn(video, 'play').mockResolvedValue()
  const pause = vi.spyOn(video, 'pause').mockImplementation(() => undefined)
  return { video, play, pause }
}

describe('the film on the landing page', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is silent, loops, can be stopped, and says in words what it shows', () => {
    lessMotion(false)
    watchers()
    const { video } = film()
    expect(video.muted).toBe(true)
    expect(video.loop).toBe(true)
    expect(video.controls).toBe(true)
    expect(video).toHaveAttribute('playsinline')
    // In words for a screen reader, and not shown: the film has captions
    expect(video).toHaveAccessibleDescription(HERO_FILM_CAPTION)
    expect(screen.getByText(HERO_FILM_CAPTION)).toHaveClass('sr-only')
  })

  it('names files that are in public', () => {
    for (const path of Object.values(HERO_FILM)) {
      // Tests run from the root of the repository
      expect(existsSync(join(process.cwd(), 'public', path)), path).toBe(true)
    }
  })

  it('plays while it is on screen, and stops when it leaves', () => {
    lessMotion(false)
    const [watch] = [watchers()]
    const { video, play, pause } = film()
    expect(play).not.toHaveBeenCalled()

    watch[0]([{ isIntersecting: true }])
    expect(play).toHaveBeenCalledTimes(1)

    Object.defineProperty(video, 'paused', { value: false, configurable: true })
    watch[0]([{ isIntersecting: false }])
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('stays stopped once a person stopped it', () => {
    lessMotion(false)
    const watch = watchers()
    const { video, play } = film()
    watch[0]([{ isIntersecting: true }])
    expect(play).toHaveBeenCalledTimes(1)

    // The person presses pause on the controls
    video.dispatchEvent(new Event('pause'))
    watch[0]([{ isIntersecting: true }])
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('does not start by itself for someone who asked for less motion', () => {
    lessMotion(true)
    const watch = watchers()
    const { play } = film()
    expect(watch).toHaveLength(0)
    expect(play).not.toHaveBeenCalled()
  })
})
