'use client'

import { useMenu } from '@peaklab/ui'
import { MoreHorizontal } from 'lucide-react'
import { type CSSProperties, type ReactNode, useLayoutEffect, useState } from 'react'

const MENU_GAP = 4

/**
 * Menu d'une colonne de la grille, toujours visible au toucher et révélé au survol à la souris.
 * Le panneau est positionné en `fixed` sous le bouton (au-dessus s'il manque de place) pour ne pas
 * être rogné par le défilement horizontal de la grille ; il se ferme au défilement de la page.
 * Le contenu reste monté quand le menu se ferme : la confirmation d'annulation qu'il ouvre doit
 * survivre à la fermeture du menu. Suivre un lien du menu le referme.
 */
export function AttendanceColumnMenu({ label, children }: { label: string; children: ReactNode }) {
  const { open, close, toggle, containerRef, triggerRef, menuRef } = useMenu()
  const [position, setPosition] = useState<CSSProperties>()

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const trigger = triggerRef.current?.getBoundingClientRect()
      const height = menuRef.current?.offsetHeight ?? 0
      if (!trigger) return
      const below = trigger.bottom + MENU_GAP
      const fitsBelow = below + height <= window.innerHeight
      setPosition({
        left: trigger.left + trigger.width / 2,
        top: fitsBelow ? below : Math.max(MENU_GAP, trigger.top - MENU_GAP - height),
      })
    }
    place()
    const dismiss = () => close(false)
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [open, close, triggerRef, menuRef])

  return (
    <div className="relative inline-block print:hidden" ref={containerRef}>
      <button
        type="button"
        ref={triggerRef}
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={label}
        className="inline-flex size-6 items-center justify-center rounded text-graphite-600 hover:bg-alabaster-800 pointer-fine:opacity-0 pointer-fine:group-hover/column:opacity-100 pointer-fine:focus-visible:opacity-100 pointer-fine:aria-expanded:opacity-100"
      >
        <MoreHorizontal aria-hidden="true" className="size-4" />
      </button>
      <div
        ref={menuRef}
        role="menu"
        style={open ? position : undefined}
        onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest('a')) close(false)
        }}
        className={`fixed z-40 w-56 -translate-x-1/2 rounded border border-alabaster-700 bg-white p-1 text-left font-normal shadow-lg ${open ? '' : 'hidden'}`}
      >
        {children}
      </div>
    </div>
  )
}
