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

/** What the visitor asked their device for. Answers how to change the theme. */
function lessMotion(asked: boolean) {
  const theme = new EventTarget()
  vi.stubGlobal('matchMedia', (query: string) =>
    Object.assign(query.includes('color-scheme') ? theme : new EventTarget(), {
      matches: asked && query.includes('prefers-reduced-motion'),
    })
  )
  return () => theme.dispatchEvent(new Event('change'))
}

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
    // Buttons of its own: the browser's bar would cover the captions
    expect(video.controls).toBe(false)
    expect(screen.getByRole('button', { name: 'Play the film' })).toBeVisible()
    expect(video).toHaveAttribute('playsinline')
    // In words for a screen reader, and not shown: the film has captions
    expect(video).toHaveAccessibleDescription(HERO_FILM_CAPTION)
    expect(screen.getByText(HERO_FILM_CAPTION)).toHaveClass('sr-only')
  })

  it('names files that are in public', () => {
    for (const path of Object.values(HERO_FILM).flatMap(Object.values)) {
      // Tests run from the root of the repository
      expect(existsSync(join(process.cwd(), 'public', path)), path).toBe(true)
    }
  })

  it('comes in the theme of the visitor, the still as well', () => {
    lessMotion(false)
    watchers()
    const { video } = film()
    const { light, dark } = HERO_FILM
    const films = [...video.querySelectorAll('source')]
    expect(
      films.map(({ media, src }) => [media, new URL(src).pathname])
    ).toEqual([
      ['(prefers-color-scheme: light)', light.src],
      ['(prefers-color-scheme: dark)', dark.src],
    ])
    const still = document.querySelector('picture')!
    expect(still.querySelector('img')).toHaveAttribute('src', light.still)
    expect(still.querySelector('source')).toHaveAttribute('srcset', dark.still)
  })

  it('changes with the theme, and only plays on when it was playing', () => {
    const changeTheme = lessMotion(false)
    const watch = watchers()
    const { video, play } = film()
    const load = vi.spyOn(video, 'load').mockImplementation(() => {})
    act(() => void changeTheme())
    expect(load).toHaveBeenCalledTimes(1)
    expect(play).not.toHaveBeenCalled()

    act(() => watch[0]([onScreen]))
    act(() => void changeTheme())
    expect(load).toHaveBeenCalledTimes(2)
    expect(play).toHaveBeenCalledTimes(2)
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

  it('marks the step it is at, and starts over with the film', () => {
    lessMotion(false)
    watchers()
    const { video } = film()
    const marked = () =>
      screen
        .getAllByRole('button', { name: /^Step/ })
        .filter((dot) => dot.hasAttribute('aria-current'))
        .map((dot) => dot.getAttribute('aria-label'))
    expect(marked()).toEqual(['Step 1 of 6: A customer takes out $90.66'])

    video.currentTime = 20
    fireEvent.timeUpdate(video)
    expect(marked()).toEqual(['Step 4 of 6: Your team reviews and releases it'])

    video.currentTime = 0
    fireEvent.timeUpdate(video)
    expect(marked()).toEqual(['Step 1 of 6: A customer takes out $90.66'])
  })

  it('plays from a step, and marks it at once', () => {
    lessMotion(false)
    watchers()
    const { video, play } = film()
    Object.defineProperty(video, 'readyState', { value: 4 })
    const check = screen.getByRole('button', { name: /A check stops it/ })
    fireEvent.click(check)
    expect(video.currentTime).toBe(13.1)
    expect(play).toHaveBeenCalledTimes(1)
    fireEvent.seeking(video)
    expect(check).toHaveAttribute('aria-current', 'step')
  })

  it('goes to a step once the film has loaded, when it had not', () => {
    lessMotion(true)
    watchers()
    const { video, play } = film()
    fireEvent.click(screen.getByRole('button', { name: /A check stops it/ }))
    fireEvent.click(screen.getByRole('button', { name: /Every step/ }))
    expect(play).toHaveBeenCalledTimes(2)
    expect(video.currentTime).toBe(0)
    fireEvent.loadedMetadata(video)
    expect(video.currentTime).toBe(35.9)

    // Once: it loads again when the theme changes, and then starts over
    video.currentTime = 0
    fireEvent.loadedMetadata(video)
    expect(video.currentTime).toBe(0)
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
