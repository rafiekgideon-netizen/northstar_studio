import { Component, type ErrorInfo, type ReactNode } from 'react'
import Provider from '@/session/Provider'
import Experience from '@/shell/Experience'
import { navigate } from '@/shell/navigation'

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
    return (
      <main className="recovery panel stack">
        <img
          src="/icons/wordmark-dark.svg"
          width="171"
          height="26"
          className="brand"
          alt="NORTH STAR 27"
          draggable={false}
        />
        <h1>Couldn’t open this view</h1>
        <p>Try again before reloading. A reload closes open drafts and clears the temporary sample.</p>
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
