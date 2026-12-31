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

/** The share of the film that has to be on screen for it to play. */
const SHOWN = 0.25

/**
 * The film on the landing page: the product at work, in place of a
 * drawing of it.
 *
 * It plays by itself only while it is on screen, and never for someone
 * who asked their device for less motion: they get the still and the
 * button. The button is always there, so anyone can stop it, and a film a
 * person stopped stays stopped. It is one button and not the browser's own
 * controls: the film has no sound, and their bar would cover its captions.
 * A screen reader gets what it shows in words.
 */
export function HeroFilm() {
  const video = useRef<HTMLVideoElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)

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
            { threshold: SHOWN }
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

  return (
    <figure className="relative w-full max-w-[30rem]">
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
        aria-label="The demo at work"
        aria-describedby="hero-film-caption"
      >
        {/* Light first: a browser that does not read `media` takes it */}
        <source media={LIGHT} src={HERO_FILM.light.src} type="video/mp4" />
        <source media={DARK} src={HERO_FILM.dark.src} type="video/mp4" />
      </video>
      <button
        type="button"
        onClick={toggle}
        aria-label={isPlaying ? 'Pause the film' : 'Play the film'}
        className="absolute right-3 bottom-3 grid size-11 cursor-pointer place-items-center rounded-pill border border-white/25 bg-black/50 text-white transition-colors outline-none hover:bg-black/80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
      >
        {isPlaying ? (
          <Pause className="size-5" aria-hidden />
        ) : (
          <Play className="size-5" aria-hidden />
        )}
      </button>
      <figcaption id="hero-film-caption" className="sr-only">
        {HERO_FILM_CAPTION}
      </figcaption>
    </figure>
  )
}
