'use client'
import { useState } from 'react'
import { Sparkles, TrendingDown } from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import { analyzeBudgetAI, type BudgetInsightsResult } from '@/features/copilot/ai'
import type { MonthKey } from '@/types/planner'
import '../today/workspace.css'

const STATUS_LABEL: Record<BudgetInsightsResult['pacingStatus'], string> = {
  on_track: 'On track',
  watch: 'Watch closely',
  over: 'Over pace',
}

export function AIBudgetInsights({ month }: { month: MonthKey }) {
  const { s } = usePlanner()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<BudgetInsightsResult | null>(null)

  async function runAnalysis() {
    setLoading(true)
    setError('')
    try {
      const res = await analyzeBudgetAI(s, month)
      setResult(res)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to analyze spending right now.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="panel ai-insights-panel" aria-label="AI spending insights and anomalies">
      <div className="between ws-head">
        <div className="ws-title-group">
          <TrendingDown size={18} aria-hidden />
          <h2>AI Spending Insights</h2>
        </div>
        <button
          type="button"
          className="btn"
          disabled={loading}
          onClick={() => void runAnalysis()}
        >
          <Sparkles size={15} className={loading ? 'ns-spin' : ''} aria-hidden />
          {loading ? 'Analyzing…' : result ? 'Refresh insights' : 'Analyze spending'}
        </button>
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {loading && (
        <div className="ws-skeletons" aria-label="Analyzing budget spending and anomalies">
          <div className="ws-skeleton-row" />
          <div className="ws-skeleton-row" />
        </div>
      )}

      {!loading && !result && !error && (
        <p className="ws-empty muted">
          Scan your {month} allocations, recent expenses, unpaid bills, and weekly headroom for pacing flags and
          reallocation ideas.
        </p>
      )}

      {!loading && result && (
        <div className="stack" style={{ gap: '12px' }}>
          <div className="bs-meta-row">
            <span className="ai-status-text">{STATUS_LABEL[result.pacingStatus]}</span>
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
              <h3>Pacing summary</h3>
              <p>{result.spendingSummary}</p>
              <h3>Bill pressure</h3>
              <p>{result.billPressure}</p>
            </div>
            <div className="ai-insights-col">
              <h3>Anomalies &amp; flags</h3>
              {result.anomalies.length ? (
                <ul>
                  {result.anomalies.map((a, idx) => (
                    <li key={`${a.title}-${idx}`}>
                      <strong>{a.title}</strong> ({a.severity}) — {a.detail}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No unusual spending flags detected.</p>
              )}
            </div>
            <div className="ai-insights-col">
              <h3>Suggested moves</h3>
              {result.recommendations.length ? (
                <ul>
                  {result.recommendations.map((rec, idx) => (
                    <li key={`${idx}-${rec.slice(0, 12)}`}>{rec}</li>
                  ))}
                </ul>
              ) : (
                <p>No reallocations needed right now.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
