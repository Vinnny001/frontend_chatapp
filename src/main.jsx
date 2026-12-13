import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import App from './App.jsx';
import './styles/base.css';
import './styles/layout.css';
import './styles/chat.css';
import './styles/panels.css';

// The phone app: no text selection anywhere but where you type (see base.css).
if (Capacitor.isNativePlatform()) document.documentElement.classList.add('native-app');

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>
);
