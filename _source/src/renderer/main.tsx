/*
 * Mailfish – renderer entry point.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import '@fontsource-variable/inter/wght.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/700.css';
import './styles/app.css';
import './styles/mail.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installGlobalKeys } from './actions';
import { useApp } from './store';

installGlobalKeys();
void useApp.getState().init();

createRoot(document.getElementById('root')!).render(<App />);
