const ERROR_CODE_GUIDANCE: Record<string, string> = {
  'auth/popup-blocked':
    'Your browser blocked the Google sign-in pop-up. Allow pop-ups for this site and try again.',
  'auth/popup-closed-by-user':
    'The Google sign-in window was closed before completing sign-in. Try again when ready.',
  'auth/cancelled-popup-request':
    'A previous sign-in window was superseded. Please click Sign in with Google again.',
  'auth/unauthorized-domain':
    'This domain is not authorized for Google sign-in yet. Add this site hostname to Firebase Authentication authorized domains.',
  'auth/network-request-failed':
    'Network connection failed while contacting Google sign-in. Check your connection and try again.',
  'auth/operation-not-allowed':
    'Google sign-in is currently disabled for this project. Enable the Google provider in Firebase Authentication.',
  'auth/account-exists-with-different-credential':
    'An account already exists with a different sign-in method for this email. Use the original sign-in provider.',
  'auth/web-storage-unsupported':
    'Browser storage is unavailable or blocked. Allow cookies and site storage, then try again.',
  'auth/too-many-requests':
    'Too many sign-in attempts were made in a short time. Wait a moment and try again.',
  'auth/user-disabled':
    'This account has been disabled. Contact the workspace administrator if this is unexpected.',
}

function extractAuthCode(err: unknown): string | null {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code
  }
  if (err instanceof Error) {
    const match = /\((auth\/[a-z0-9-]+)\)/.exec(err.message)
    if (match) return match[1]
  }
  return null
}

/**
 * Maps Firebase Auth and sign-in errors to concise, actionable user guidance
 * without exposing tokens, email addresses, or stack traces.
 */
export function describeAuthError(err: unknown): string {
  const code = extractAuthCode(err)
  if (code && ERROR_CODE_GUIDANCE[code]) {
    return `${ERROR_CODE_GUIDANCE[code]} (${code})`
  }
  if (err instanceof Error && /access token/i.test(err.message)) {
    return 'Google signed you in, but Workspace access was not granted. Try again and confirm the requested permissions.'
  }
  if (code) {
    return `Google sign-in could not be completed (${code}). Please try again.`
  }
  return 'Sign-in could not be completed. Allow pop-ups for this site and try again.'
}

/**
 * Formats an unexpected runtime error for display inside the ErrorBoundary
 * while redacting any accidental email addresses or token-like strings.
 */
export function safeBoundaryMessage(err: Error | null): string | null {
  if (!err?.message) return null
  const cleaned = err.message
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[redacted]')
    .replace(/(AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z._-]+)/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return null
  return cleaned.length > 180 ? `${cleaned.slice(0, 177)}…` : cleaned
}
