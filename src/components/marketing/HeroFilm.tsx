'use client'

import { useEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'

/**
 * The film and the still that shows before it plays, in `public/film`. Both
 * come in the visitor's theme, as the page around them does.
 */
export const HERO_FILM = {
  light: {
    src: '/film/held-withdrawal-light.mp4',
    still: '/film/held-withdrawal-light.jpg',
  },
  dark: {
    src: '/film/held-withdrawal-dark.mp4',
    still: '/film/held-withdrawal-dark.jpg',
  },
} as const

const LIGHT = '(prefers-color-scheme: light)'
const DARK = '(prefers-color-scheme: dark)'

/**
 * What the film shows, for a screen reader. The film carries its own
 * captions, so the page does not show these words.
 */
export const HERO_FILM_CAPTION =
  'A short film of the demo, without sound. A customer takes out money, a check stops it, someone on the team releases it, and every step is on record.'

/**
 * The steps the film shows: the second at which the caption of each comes in,
 * and its words. They change with the film.
 */
const STEPS = [
  { start: 0, says: 'A customer takes out $90.66' },
  { start: 8.1, says: 'The code is for this payment only' },
  { start: 13.1, says: 'A check stops it' },
  { start: 17.3, says: 'Your team reviews and releases it' },
  { start: 30.9, says: 'The customer sees it go through' },
  { start: 35.9, says: 'Every step is on record' },
] as const

/** The share of the film that has to be on screen for it to play. */
const SHOWN = 0.25

/**
 * The film on the landing page: the product at work, in place of a
 * drawing of it.
 *
 * It plays by itself only while it is on screen, and never for someone
 * who asked their device for less motion: they get the still and the
 * button. The button is always there, so anyone can stop it, and a film a
 * person stopped stays stopped. A dot for each step says how far the film is,
 * and plays it from there. The browser's own controls are not used: the film
 * has no sound, and their bar would cover its captions. A screen reader gets
 * what it shows in words.
 */
export function HeroFilm() {
  const video = useRef<HTMLVideoElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [step, setStep] = useState(0)

  useEffect(() => {
    const film = video.current
    if (!film) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    let stoppedByPerson = false
    let pausing = false
    const onPause = () => {
      if (!pausing) stoppedByPerson = true
      pausing = false
    }
    const onPlay = () => {
      stoppedByPerson = false
    }
    film.addEventListener('pause', onPause)
    film.addEventListener('play', onPlay)

    const play = () => {
      // A browser may refuse to start a film by itself: the still stays
      void film.play().catch(() => undefined)
    }
    const watcher =
      'IntersectionObserver' in window
        ? new IntersectionObserver(
            (entries) => {
              // Several readings can arrive at once: the newest counts.
              // The share is read itself, as browsers differ on when
              // they call a film that is partly on screen intersecting.
              const entry = entries.at(-1)
              if (!entry) return
              if (entry.intersectionRatio >= SHOWN) {
                if (!stoppedByPerson) play()
              } else if (!film.paused) {
                pausing = true
                film.pause()
              }
            },
            // At nothing as well: a film started while little of it shows
            // would play on after it has left
            { threshold: [0, SHOWN] }
          )
        : null
    if (watcher) watcher.observe(film)
    else play()

    return () => {
      watcher?.disconnect()
      film.removeEventListener('pause', onPause)
      film.removeEventListener('play', onPlay)
    }
  }, [])

  // A browser picks the film once. When the theme changes, it picks again
  useEffect(() => {
    const theme = window.matchMedia(DARK)
    const pickAgain = () => {
      const film = video.current
      if (!film) return
      const wasPlaying = !film.paused
      film.load()
      if (wasPlaying) void film.play().catch(() => setIsPlaying(false))
    }
    theme.addEventListener('change', pickAgain)
    return () => theme.removeEventListener('change', pickAgain)
  }, [])

  const toggle = () => {
    const film = video.current
    if (!film) return
    if (film.paused) void film.play().catch(() => undefined)
    else film.pause()
  }

  const readStep = () => {
    const now = video.current?.currentTime ?? 0
    setStep(STEPS.findLastIndex(({ start }) => now >= start))
  }

  const playFrom = (start: number) => {
    const film = video.current
    if (!film) return
    const go = () => {
      film.currentTime = start
    }
    // A film that has not loaded yet goes there once it has
    if (film.readyState > 0) go()
    else film.addEventListener('loadedmetadata', go, { once: true })
    void film.play().catch(() => undefined)
  }

  return (
    <figure className="w-full max-w-[30rem]">
      <div className="relative">
        {/* Under the film, which is see-through until it plays: a video has one
            poster, whatever the theme. Its border is as wide as the film's, or
            the picture would shrink by a pixel when the film starts */}
        <picture>
          <source media={DARK} srcSet={HERO_FILM.dark.still} />
          <img
            src={HERO_FILM.light.still}
            alt=""
            width={1440}
            height={1440}
            className="absolute inset-0 size-full rounded-card border border-transparent"
          />
        </picture>
        <video
          ref={video}
          className="relative aspect-square w-full rounded-card border border-border"
          width={1440}
          height={1440}
          muted
          loop
          playsInline
          preload="none"
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onTimeUpdate={readStep}
          onSeeking={readStep}
          aria-label="The demo at work"
          aria-describedby="hero-film-caption"
        >
          {/* Light first: a browser that does not read `media` takes it */}
          <source media={LIGHT} src={HERO_FILM.light.src} type="video/mp4" />
          <source media={DARK} src={HERO_FILM.dark.src} type="video/mp4" />
        </video>
      </div>
      {/* Small to look at. What a finger can press is 44 pixels high */}
      <div className="mt-2 flex justify-center">
        <button
          type="button"
          onClick={toggle}
          aria-label={isPlaying ? 'Pause the film' : 'Play the film'}
          className="relative mr-1 grid size-6 cursor-pointer place-items-center rounded-pill text-fg-muted transition-colors outline-none before:absolute before:-inset-y-2.5 before:-right-1 before:-left-4 hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
        >
          {isPlaying ? (
            <Pause className="size-3.5 fill-current stroke-0" aria-hidden />
          ) : (
            <Play className="size-3.5 fill-current stroke-0" aria-hidden />
          )}
        </button>
        {STEPS.map(({ start, says }, i) => (
          <button
            key={start}
            type="button"
            onClick={() => playFrom(start)}
            aria-label={`Step ${i + 1} of ${STEPS.length}: ${says}`}
            aria-current={i === step ? 'step' : undefined}
            className="group relative grid size-6 cursor-pointer place-items-center rounded-pill outline-none before:absolute before:inset-x-0 before:-inset-y-2.5 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="size-1.5 rounded-pill bg-fg-subtle/75 transition-colors group-hover:bg-fg-muted group-aria-[current=step]:size-2 group-aria-[current=step]:bg-fg forced-colors:bg-[CanvasText]! group-aria-[current=step]:forced-colors:bg-[Highlight]!" />
          </button>
        ))}
      </div>
      <figcaption id="hero-film-caption" className="sr-only">
        {HERO_FILM_CAPTION}
      </figcaption>
    </figure>
  )
}
