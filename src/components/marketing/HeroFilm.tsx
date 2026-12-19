'use client'

import { useEffect, useRef } from 'react'

/** The film and the still it shows before it plays, in `public/film`. */
export const HERO_FILM = {
  src: '/film/held-withdrawal.mp4',
  poster: '/film/held-withdrawal.jpg',
} as const

/**
 * What the film shows, for a screen reader. The film carries its own
 * captions, so the page does not show these words.
 */
export const HERO_FILM_CAPTION =
  'A 30 second film of the demo, without sound. Screening holds a withdrawal, a reviewer releases it, and the record shows every step down to the ledger postings.'

/** The share of the film that has to be on screen for it to play. */
const SHOWN = 0.25

/**
 * The film on the landing page: the product at work, in place of a
 * drawing of it.
 *
 * It plays by itself only while it is on screen, and never for someone
 * who asked their device for less motion: they get the still and the
 * controls. The controls are always there, so anyone can stop it, and
 * a film a person stopped stays stopped. A screen reader gets what it
 * shows in words.
 */
export function HeroFilm() {
  const video = useRef<HTMLVideoElement>(null)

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

  return (
    <figure className="w-full max-w-[30rem]">
      <video
        ref={video}
        className="aspect-square w-full rounded-card border border-border bg-surface"
        src={HERO_FILM.src}
        poster={HERO_FILM.poster}
        width={1080}
        height={1080}
        muted
        loop
        playsInline
        controls
        preload="none"
        aria-label="The demo at work"
        aria-describedby="hero-film-caption"
      />
      <figcaption id="hero-film-caption" className="sr-only">
        {HERO_FILM_CAPTION}
      </figcaption>
    </figure>
  )
}
