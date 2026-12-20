import './ensure-temporal';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { App } from './App';
import { initI18n } from './i18n';
import { followSystemColorScheme } from './theme';
import { register } from './push';
import { identifyStandaloneWindow } from './standalone';
import './index.css';

followSystemColorScheme();
identifyStandaloneWindow();
if ('serviceWorker' in navigator) void register().catch(() => undefined);

const i18n = await initI18n();
const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

createRoot(container).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <App />
    </I18nextProvider>
  </StrictMode>,
);
