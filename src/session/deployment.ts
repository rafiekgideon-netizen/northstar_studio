// Optional build-time switch for a deliberately disconnected demonstration.
// API authorisation is independent and always enforced on the server.
// Defaults to local device-only mode unless VITE_NORTHSTAR_DEVICE_ONLY is set to "false".
export function devicePreview() {
  return import.meta.env.VITE_NORTHSTAR_DEVICE_ONLY !== 'false'
}
