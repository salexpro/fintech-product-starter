import { act, fireEvent, render, screen } from '@testing-library/react'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HERO_FILM, HERO_FILM_CAPTION, HeroFilm } from './HeroFilm'

/** How much of the film is on screen, as the browser reports it. */
type Reading = { intersectionRatio: number }
type Watch = (entries: Reading[]) => void

const onScreen: Reading = { intersectionRatio: 1 }
const offScreen: Reading = { intersectionRatio: 0 }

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
  // As a browser does it: the film knows whether it plays, and says
  // so when it is stopped
  let paused = true
  Object.defineProperty(video, 'paused', { get: () => paused })
  const play = vi.spyOn(video, 'play').mockImplementation(() => {
    paused = false
    video.dispatchEvent(new Event('play'))
    return Promise.resolve()
  })
  const pause = vi.spyOn(video, 'pause').mockImplementation(() => {
    paused = true
    video.dispatchEvent(new Event('pause'))
  })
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
    // One button of its own: the browser's bar would cover the captions
    expect(video.controls).toBe(false)
    expect(screen.getByRole('button', { name: 'Play the film' })).toBeVisible()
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
    const { play, pause } = film()
    expect(play).not.toHaveBeenCalled()

    act(() => watch[0]([onScreen]))
    expect(play).toHaveBeenCalledTimes(1)

    act(() => watch[0]([offScreen]))
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it("plays again when it comes back: its own stop is not a person's", () => {
    lessMotion(false)
    const watch = watchers()
    const { play, pause } = film()
    act(() => watch[0]([onScreen]))
    act(() => watch[0]([offScreen]))
    expect(pause).toHaveBeenCalledTimes(1)
    act(() => watch[0]([onScreen]))
    expect(play).toHaveBeenCalledTimes(2)
  })

  it('counts as on screen from a quarter of it, and goes by the newest reading', () => {
    lessMotion(false)
    const watch = watchers()
    const { play, pause } = film()
    act(() => watch[0]([{ intersectionRatio: 0.1 }]))
    expect(play).not.toHaveBeenCalled()
    // Several readings can arrive at once, oldest first
    act(() => watch[0]([offScreen, { intersectionRatio: 0.25 }]))
    expect(play).toHaveBeenCalledTimes(1)
    act(() => watch[0]([onScreen, { intersectionRatio: 0.2 }]))
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('stays stopped once a person stopped it, and goes on when they say so', () => {
    lessMotion(false)
    const watch = watchers()
    const { play, pause } = film()
    act(() => watch[0]([onScreen]))
    expect(play).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Pause the film' }))
    expect(pause).toHaveBeenCalledTimes(1)
    act(() => watch[0]([onScreen]))
    expect(play).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Play the film' }))
    expect(play).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'Pause the film' })).toBeVisible()
  })

  it('does not start by itself for someone who asked for less motion', () => {
    lessMotion(true)
    const watch = watchers()
    const { play } = film()
    expect(watch).toHaveLength(0)
    expect(play).not.toHaveBeenCalled()

    // They can still start it
    fireEvent.click(screen.getByRole('button', { name: 'Play the film' }))
    expect(play).toHaveBeenCalledTimes(1)
  })
})
