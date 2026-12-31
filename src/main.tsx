import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ui/ErrorBoundary.tsx';
import { I18nProvider } from './i18n/index.tsx';
import { SplashScreen } from './components/ui/SplashScreen.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <I18nProvider>
      <SplashScreen />
      <App />
    </I18nProvider>
  </ErrorBoundary>
);
