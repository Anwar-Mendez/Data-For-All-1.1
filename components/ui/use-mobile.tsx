import * as React from 'react'

const MOBILE_BREAKPOINT = 768

/**
 * Detecta si el viewport es móvil.
 *
 * El valor inicial se calcula en un inicializador perezoso (no dentro del
 * efecto) y el efecto solo se suscribe a los cambios de la media query, para
 * no provocar renders en cascada.
 */
export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    return window.innerWidth < MOBILE_BREAKPOINT
  })

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
    const onChange = () => setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])

  return isMobile
}
