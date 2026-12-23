import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
// Giao diện 2.0: index.css (font tự host + Tailwind) trước, styles.css cũ sau cho các màn chưa chuyển.
import './index.css';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
