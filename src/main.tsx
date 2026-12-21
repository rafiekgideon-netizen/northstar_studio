import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import './ui/tokens.css'
import './ui/components.css'
import './session/access.css'

createRoot(document.getElementById('root')!).render(<App />)
