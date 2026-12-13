import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { LANG } from './config'

// CSS uppercases a lot of the HUD, and only with the right language does
// "kişisel" become "KİŞİSEL" rather than "KIŞISEL".
document.documentElement.lang = LANG

// Deliberately no StrictMode: its double-invoked effects would open the
// microphone and arm the wake-word engine twice, and the second subscription
// steals the audio stream from the first.
createRoot(document.getElementById('root')!).render(<App />)
