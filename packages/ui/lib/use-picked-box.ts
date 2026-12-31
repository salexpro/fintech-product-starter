import { useLayoutEffect, useState, type RefObject } from 'react'

/** The picked choice's box, in pixels from its list's top left corner. */
interface PickedBox {
  x: number
  y: number
  width: number
  height: number
}

function measure(list: HTMLElement, picked: string): PickedBox | null {
  const choice = list.querySelector<HTMLElement>(picked)
  // A choice with no width is not laid out yet, for example inside a
  // closed dialog.
  if (!choice || choice.offsetWidth === 0) return null
  return {
    x: choice.offsetLeft,
    y: choice.offsetTop,
    width: choice.offsetWidth,
    height: choice.offsetHeight,
  }
}

function sameBox(a: PickedBox | null, b: PickedBox | null) {
  if (a === null || b === null) return a === b
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  )
}

/**
 * Follows the position of the picked choice in a row of them, so one
 * indicator can slide between the choices: the tabs, and the segmented
 * control. Radix marks the picked one with data-state, a menu of links with
 * aria-current. Watching these works the same for a controlled and an
 * uncontrolled list.
 *
 * Null until the choices are laid out. The list has to be positioned.
 */
export function usePickedBox(
  listRef: RefObject<HTMLElement | null>,
  /** A selector for every choice, and one for the picked one. */
  { every, picked }: { every: string; picked: string }
) {
  const [box, setBox] = useState<PickedBox | null>(null)

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return

    const update = () => {
      const next = measure(list, picked)
      setBox((current) => (sameBox(current, next) ? current : next))
    }

    // Choices move when a label changes, a font loads or the list resizes
    const resizes =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    const watchSizes = () => {
      if (!resizes) return
      resizes.observe(list)
      for (const choice of list.querySelectorAll(every)) {
        resizes.observe(choice)
      }
    }

    const changes = new MutationObserver((records) => {
      if (records.some((record) => record.type === 'childList')) watchSizes()
      update()
    })
    changes.observe(list, {
      attributes: true,
      attributeFilter: ['data-state', 'aria-current'],
      childList: true,
      subtree: true,
    })

    watchSizes()
    update()

    return () => {
      changes.disconnect()
      resizes?.disconnect()
    }
  }, [listRef, every, picked])

  return box
}
