import { isPreview } from './webApi' // first: provides window.api in the browser preview
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { CaptureView } from './components/CaptureView'
import './styles.css'
import { initTheme } from './theme'

initTheme()

// The page the diff-images GitHub Action screenshots (browser preview only): see CaptureView.
const params = new URLSearchParams(location.search)
const capture = isPreview && params.has('capture')

createRoot(document.getElementById('root')!).render(<StrictMode>{capture ? <CaptureView params={params} /> : <App />}</StrictMode>)
