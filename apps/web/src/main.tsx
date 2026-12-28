import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './style.css';
const root = document.getElementById('root');
if (!root) throw new Error('Не найдено окно приложения.');
createRoot(root).render(<App />);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {
    // Local data stays available, but first-time offline shell installation was not confirmed.
    document.documentElement.dataset.offlineShell = 'unavailable';
  });
}
