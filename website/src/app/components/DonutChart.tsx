import type {ReactNode} from 'react'

type DonutSegment = {
  id: string
  value: number
  color: string
}

const CIRCUMFERENCE = 100

export function DonutChart({
  segments,
  size,
  thickness,
  label,
  children,
}: {
  segments: ReadonlyArray<DonutSegment>
  size: number
  thickness: number
  label?: string
  children?: ReactNode
}) {
  const total = segments.reduce((sum, segment) => {
    return sum + segment.value
  }, 0)
  const radius = (size - thickness) / 2
  const gap =
    segments.filter(segment => {
      return segment.value > 0
    }).length > 1
      ? Math.min(2, (thickness / (2 * Math.PI * radius)) * 100)
      : 0
  let offset = 0

  return (
    <div className="relative shrink-0 grid place-items-center" style={{width: size, height: size}}>
      <svg
        aria-hidden={label ? undefined : 'true'}
        aria-label={label}
        className="-rotate-90"
        height={size}
        role={label ? 'img' : undefined}
        viewBox={`0 0 ${size} ${size}`}
        width={size}
      >
        {total === 0 ? (
          <circle
            cx={size / 2}
            cy={size / 2}
            fill="none"
            r={radius}
            stroke="var(--borderColor-muted)"
            strokeWidth={thickness}
          />
        ) : (
          segments.map(segment => {
            const length = (segment.value / total) * CIRCUMFERENCE
            const dash = Math.max(length - gap, Math.min(length, 0.5))
            const circle = (
              <circle
                cx={size / 2}
                cy={size / 2}
                fill="none"
                key={segment.id}
                pathLength={CIRCUMFERENCE}
                r={radius}
                stroke={segment.color}
                strokeDasharray={`${dash} ${CIRCUMFERENCE - dash}`}
                strokeDashoffset={-offset}
                strokeWidth={thickness}
              />
            )
            offset += length
            return segment.value > 0 ? circle : null
          })
        )}
      </svg>
      {children ? <div className="absolute inset-0 grid place-items-center text-center">{children}</div> : null}
    </div>
  )
}

export type {DonutSegment}
