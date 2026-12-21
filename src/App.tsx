import { Component, type ErrorInfo, type ReactNode } from 'react'
import Provider from '@/session/Provider'
import Experience from '@/shell/Experience'
import { navigate } from '@/shell/navigation'
import { safeBoundaryMessage } from '@/session/access-errors'
import { Wordmark } from '@/ui/PillarIcon'

type BoundaryState = { error: Error | null }

class ErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error }
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error UI provides safe retry and reset actions.
  }

  render() {
    if (!this.state.error) return this.props.children
    const theme =
      typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light'
        ? 'light'
        : 'dark'
    const detail = safeBoundaryMessage(this.state.error)
    return (
      <main className="recovery panel stack">
        <Wordmark theme={theme} />
        <h1>Couldn’t open this view</h1>
        <p>Try again before reloading. A reload closes open drafts and clears the temporary sample.</p>
        {detail && (
          <p className="muted mono" role="status">
            {detail}
          </p>
        )}
        <button className="btn primary" onClick={() => this.setState({ error: null })}>
          Try again
        </button>
        <button
          className="btn"
          onClick={() => {
            this.setState({ error: null })
            navigate('/')
          }}
        >
          Return to Today
        </button>
      </main>
    )
  }
}

export default function App() {
  return (
    <ErrorBoundary>
      <Provider>
        <Experience />
      </Provider>
    </ErrorBoundary>
  )
}
