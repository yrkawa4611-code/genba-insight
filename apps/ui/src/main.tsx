import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'

// Construct once outside React rendering, including StrictMode's repeated renders.
const router = createBrowserRouter([{ path: '*', element: <App /> }])
if (import.meta.hot) import.meta.hot.dispose(() => router.dispose())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
)
