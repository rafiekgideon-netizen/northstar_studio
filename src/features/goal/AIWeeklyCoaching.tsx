'use client'
import { useState } from 'react'
import { Compass, Sparkles } from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import { useLiveWorkspace } from '@/lib/WorkspaceContext'
import { generateWeeklyCoachingAI, type WeeklyCoachingResult } from '@/features/copilot/ai'
import '../today/workspace.css'

export function AIWeeklyCoaching() {
  const { s } = usePlanner()
  const { calendar, gmail } = useLiveWorkspace()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<WeeklyCoachingResult | null>(null)

  async function runCoaching() {
    setLoading(true)
    setError('')
    try {
      const res = await generateWeeklyCoachingAI(s, calendar.items, gmail.items)
      setResult(res)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to generate coaching summary right now.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="panel ai-insights-panel" aria-label="AI weekly review and goal coaching">
      <div className="between ws-head">
        <div className="ws-title-group">
          <Compass size={18} aria-hidden />
          <h2>AI Weekly Review &amp; Coaching</h2>
        </div>
        <button
          type="button"
          className="btn"
          disabled={loading}
          onClick={() => void runCoaching()}
        >
          <Sparkles size={15} className={loading ? 'ns-spin' : ''} aria-hidden />
          {loading ? 'Reviewing…' : result ? 'Refresh review' : 'Generate coaching'}
        </button>
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {loading && (
        <div className="ws-skeletons" aria-label="Synthesizing weekly review and revenue coaching">
          <div className="ws-skeleton-row" />
          <div className="ws-skeleton-row" />
        </div>
      )}

      {!loading && !result && !error && (
        <p className="ws-empty muted">
          Synthesize paid MRR pacing, client gaps, overdue drift, live calendar meetings, and next-week focus
          priorities into a concise founder coaching brief.
        </p>
      )}

      {!loading && result && (
        <div className="stack" style={{ gap: '12px' }}>
          <div className="bs-meta-row">
            <span className="ai-status-text">Weekly coaching summary</span>
            <span aria-hidden>·</span>
            <span className="mono">{result.model}</span>
            <span aria-hidden>·</span>
            <span className="mono">{result.latencyMs} ms</span>
          </div>
          <p className="ws-ai-summary" style={{ color: 'var(--color-ink)' }}>
            {result.headline}
          </p>
          <div className="ai-insights-grid">
            <div className="ai-insights-col">
              <h3>Wins &amp; progress</h3>
              {result.wins.length ? (
                <ul>
                  {result.wins.map((w, idx) => (
                    <li key={`${idx}-${w.slice(0, 12)}`}>{w}</li>
                  ))}
                </ul>
              ) : (
                <p>No completed wins recorded in this snapshot.</p>
              )}
              <h3>Drift alerts</h3>
              {result.driftAlerts.length ? (
                <ul>
                  {result.driftAlerts.map((d, idx) => (
                    <li key={`${idx}-${d.slice(0, 12)}`}>{d}</li>
                  ))}
                </ul>
              ) : (
                <p>No drift alerts flagged.</p>
              )}
            </div>
            <div className="ai-insights-col">
              <h3>Revenue coaching</h3>
              <p>{result.revenueCoaching}</p>
            </div>
            <div className="ai-insights-col">
              <h3>Next week focus</h3>
              {result.nextWeekFocus.length ? (
                <ul>
                  {result.nextWeekFocus.map((f, idx) => (
                    <li key={`${idx}-${f.slice(0, 12)}`}>{f}</li>
                  ))}
                </ul>
              ) : (
                <p>Stay consistent on your core daily actions.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
