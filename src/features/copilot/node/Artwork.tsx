import { useId, type Ref } from 'react'
import { usePlanner } from '@/session/Provider'

// Studio's two editions share paths. Only the three exterior keylines change.
function useEdge() {
  return usePlanner().theme === 'dark' ? '#CBD2DD' : '#364457'
}

export function NodeMark({ size = 24, hidden = false }: { size?: number; hidden?: boolean }) {
  const edge = useEdge()
  if (size < 16 || size >= 40) return null
  const tiny = size < 19
  return (
    <svg
      className="pilot-mark"
      data-node-mark={tiny ? 16 : 24}
      aria-hidden="true"
      focusable="false"
      visibility={hidden ? 'hidden' : undefined}
      viewBox={tiny ? '0 0 16 16' : '0 0 24 24'}
      width={size}
      height={size}
    >
      {tiny ? (
        <g strokeLinejoin="round">
          <path
            fill="#526178"
            stroke={edge}
            strokeWidth=".7"
            d="M8 2.65C4.35 2.65 2.3 5 2.3 8.5S4.4 13.35 8 13.35 13.7 12 13.7 8.5 11.65 2.65 8 2.65Z"
          />
          <path
            fill="#050608"
            d="M7.4 2.85L8 5.75 8.6 2.85Z M8 5.4C4.5 5.4 3.4 6.7 3.4 9.1S5.3 12.35 8 12.35 12.6 11.5 12.6 9.1 11.5 5.4 8 5.4Z"
            fillRule="nonzero"
          />
          <g>
            <path
              d="M.52 5.6L2.95 7.9Q2.8 10.65 3.5 11.8Q.52 10.2 .52 5.6Z"
              fill="#364457"
              stroke={edge}
              strokeWidth=".65"
            />
            <path d="M.55 5.55L2.95 7.9 2.95 9.15 .75 6.95Z" fill="#CBD2DD" />
          </g>
          <g transform="translate(16) scale(-1 1)">
            <path
              d="M.52 5.6L2.95 7.9Q2.8 10.65 3.5 11.8Q.52 10.2 .52 5.6Z"
              fill="#364457"
              stroke={edge}
              strokeWidth=".65"
            />
            <path d="M.55 5.55L2.95 7.9 2.95 9.15 .75 6.95Z" fill="#CBD2DD" />
          </g>
          <g data-part="optics" fill="#F7F8FB">
            <rect x="5" y="7.1" width="1.75" height="3.45" rx="0.875" />
            <rect x="9.25" y="7.1" width="1.75" height="3.45" rx="0.875" />
          </g>
        </g>
      ) : (
        <g strokeLinejoin="round">
          <path
            fill="#526178"
            stroke={edge}
            strokeWidth=".7"
            d="M12 3.8C6.3 3.8 3.15 7.1 3.15 12.5S6.5 20.2 12 20.2 20.85 17.9 20.85 12.5 17.7 3.8 12 3.8Z"
          />
          <path
            fill="#050608"
            d="M11.25 4L12 9 12.75 4Z M12 9.1C11.7 8.3 11.5 7.9 10.7 7.9C6.75 7.9 5 9.95 5 13.4S7.3 18.4 12 18.4 19 16.85 19 13.4 17.25 7.9 13.3 7.9Q12.45 7.9 12 9.1Z"
            fillRule="nonzero"
          />
          <g>
            <path
              d="M.85 8.1L4 11.3Q3.9 15.4 5.1 17.9Q.85 15.3 .85 8.1Z"
              fill="#364457"
              stroke={edge}
              strokeWidth=".65"
            />
            <path d="M.85 8.1L4 11.3 4 12.85 1 9.6Z" fill="#CBD2DD" />
          </g>
          <g transform="translate(24) scale(-1 1)">
            <path
              d="M.85 8.1L4 11.3Q3.9 15.4 5.1 17.9Q.85 15.3 .85 8.1Z"
              fill="#364457"
              stroke={edge}
              strokeWidth=".65"
            />
            <path d="M.85 8.1L4 11.3 4 12.85 1 9.6Z" fill="#CBD2DD" />
          </g>
          <g data-part="optics" fill="#F7F8FB">
            <rect x="7.6" y="11" width="2.3" height="4.8" rx="1.15" />
            <rect x="14.1" y="11" width="2.3" height="4.8" rx="1.15" />
          </g>
        </g>
      )}
    </svg>
  )
}

export function NodePortrait({ ref }: { ref: Ref<SVGSVGElement> }) {
  const edge = useEdge()
  const id = useId()
  return (
    <svg
      ref={ref}
      className="pilot-portrait"
      viewBox="0 0 120 120"
      width="64"
      height="64"
      aria-hidden="true"
      focusable="false"
      data-node-state="READY"
    >
      <defs>
        <linearGradient id={id + '-alloy'} x1="0" y1="0" x2=".68" y2=".84">
          <stop stopColor="#CBD2DD" />
          <stop offset=".16" stopColor="#A7B1C1" />
          <stop offset=".43" stopColor="#526178" />
          <stop offset=".77" stopColor="#364457" />
          <stop offset="1" stopColor="#1B1F2A" />
        </linearGradient>
        <linearGradient id={id + '-wing'} x1=".12" y1=".15" x2=".55" y2="1">
          <stop stopColor="#526178" />
          <stop offset=".52" stopColor="#364457" />
          <stop offset="1" stopColor="#161922" />
        </linearGradient>
        <linearGradient id={id + '-rim'} x2=".4" y2="1">
          <stop stopColor="#F7F8FB" />
          <stop offset="1" stopColor="#A7B1C1" />
        </linearGradient>
        <radialGradient id={id + '-black'} cx=".33" cy=".22" r=".88">
          <stop stopColor="#1B1F2A" />
          <stop offset=".68" stopColor="#050608" />
          <stop offset="1" stopColor="#0E1015" />
        </radialGradient>
        <linearGradient id={id + '-keel'} x1="0" y1=".48" x2="1" y2=".48">
          <stop stopColor="#364457" />
          <stop offset=".42" stopColor="#111723" />
          <stop offset="1" stopColor="#050608" />
        </linearGradient>
      </defs>
      <g data-part="head" strokeLinejoin="round">
        <path
          d="M60 20.4C33 20.4 17.8 36.4 17.8 63C17.8 89 33 99.6 60 99.6S102.2 89 102.2 63C102.2 36.4 87 20.4 60 20.4Z"
          fill={'url(#' + id + '-alloy)'}
          stroke={edge}
          strokeWidth=".6"
        />
        <path d="M58.2 20.6L60 47.6 61.8 20.6Z" fill={'url(#' + id + '-keel)'} />
        <path d="M61.8 20.6L60 47.6" stroke="#CBD2DD" strokeWidth=".4" opacity=".65" />
        <path
          d="M60 47.6C59.55 43 59.9 40.3 56.5 40.3C36.2 40.8 25.2 48.3 25.2 67.2C25.2 85.4 37.5 92.1 60 92.1S94.8 85.4 94.8 67.2C94.8 48.3 83.8 40.8 63.5 40.3C60.1 40.3 60.45 43 60 47.6Z"
          stroke="#161922"
          strokeWidth="1.3"
          fill={'url(#' + id + '-black)'}
        />
        <g data-part="left-vane">
          <path
            d="M6 40.9Q5 39.8 4.85 42.3C4.4 61 10.6 79.3 22.8 88.2Q24 88.8 23.4 86.6C19.7 77 21.8 65.5 20.6 61.2Q20.1 58.1 17.9 55.2Z"
            fill={'url(#' + id + '-wing)'}
            stroke={edge}
            strokeWidth=".55"
          />
          <path
            fill={'url(#' + id + '-rim)'}
            d="M5 41.2C5.4 47.4 9.5 50.3 17.7 59.2Q20.4 62.3 21 65C20.9 58.2 19 57 17.4 54.8L6 40.9Q5.1 39.9 5 41.2Z"
          />
        </g>
        <g data-part="right-vane" transform="translate(120) scale(-1 1)">
          <path
            d="M6 40.9Q5 39.8 4.85 42.3C4.4 61 10.6 79.3 22.8 88.2Q24 88.8 23.4 86.6C19.7 77 21.8 65.5 20.6 61.2Q20.1 58.1 17.9 55.2Z"
            fill={'url(#' + id + '-wing)'}
            stroke={edge}
            strokeWidth=".55"
          />
          <path
            fill={'url(#' + id + '-rim)'}
            d="M5 41.2C5.4 47.4 9.5 50.3 17.7 59.2Q20.4 62.3 21 65C20.9 58.2 19 57 17.4 54.8L6 40.9Q5.1 39.9 5 41.2Z"
          />
        </g>
        <g data-part="optics" fill="#F7F8FB">
          <rect x="39.9" y="57.1" width="8.8" height="18.2" rx="4.4" />
          <rect x="71.3" y="57.1" width="8.8" height="18.2" rx="4.4" />
        </g>
      </g>
    </svg>
  )
}
