'use client'
import type { Pillar } from '@/types/planner'
import { usePlanner } from '@/session/Provider'

export const pillarLabels: Record<Pillar, string> = {
  lais: 'LAIS',
  trading: 'Trading',
  family: 'Family',
  fitness: 'Fitness',
  dayJob: 'GP Tyres',
  budget: 'Budget',
}
const slugs = { lais: 'lais', trading: 'trading', family: 'family', fitness: 'fitness', dayJob: 'gp-tyres', budget: 'budget' } as const satisfies Record<Pillar, string>

export function artwork(pillar: Pillar, size: number, theme: 'dark' | 'light') {
  if (!Object.hasOwn(slugs, pillar) || !Number.isFinite(size) || size <= 0) throw new TypeError('Invalid pillar artwork')
  const variant = size <= 18 ? 'glyph-16' : size < (pillar === 'dayJob' ? 96 : 40) ? 'compact-24' : 'full'
  return { variant, src: `/icons/pillar-${theme === 'light' ? 'light' : 'dark'}-${variant}-${slugs[pillar]}.svg` }
}

/** Exact kit files go directly through the offline allowlist, without an optimiser URL. */
export function PillarIcon({ pillar, size = 24, standalone = false, className = '' }: {
  pillar: Pillar
  size?: number
  standalone?: boolean
  className?: string
}) {
  const { theme } = usePlanner()
  const { src, variant } = artwork(pillar, size, theme)
  const wide = pillar === 'dayJob' && variant === 'full'
  const height = wide ? size * 266 / 600 : size
  return (
    <picture className={`pillar-art ${className}`} style={{ width: size, height }} data-mark={pillar} data-variant={variant}>
      {wide && size <= 190 && <source media={`(max-resolution: ${190 / size}dppx)`} srcSet="/icons/pillar-gp-original.svg" type="image/svg+xml" />}
      <img src={src} width={size} height={Math.round(height)} alt={standalone ? pillarLabels[pillar] : ''} draggable={false} />
    </picture>
  )
}

export function Brand() {
  const { theme } = usePlanner()
  return <Wordmark theme={theme} />
}
export function Wordmark({theme}:{theme:'dark'|'light'}) {
  // eslint-disable-next-line @next/next/no-img-element -- Static outlined artwork is precached as-is.
  return <img src={`/icons/wordmark-${theme}.svg`} width="171" height="26" className="brand" alt="NORTH STAR 27" draggable={false} />
}
