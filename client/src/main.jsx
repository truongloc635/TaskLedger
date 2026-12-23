import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
// Giao diện 2.0: toàn bộ CSS nằm trong index.css (font tự host + Tailwind). styles.css cũ đã bỏ.
import './index.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
