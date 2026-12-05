import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.js';
// Self-hosted Inter (was Google Fonts CDN) — an exam app shouldn't depend on an
// external CDN being reachable to render its own UI correctly. Vite bundles the
// woff2 files referenced by these @font-face declarations. (v3.5.29)
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
