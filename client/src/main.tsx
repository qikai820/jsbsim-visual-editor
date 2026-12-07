import { migrateModelStorage } from './utils/modelStorage';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installDisplayScaling } from './utils/displayScale';
import { trimBrowserCaches } from './utils/browserCache';
import { NativePx4Toolbox } from './components/Px4ToolboxWindow';
import { useLanguage } from './i18n';
import './appTheme.css';

trimBrowserCaches();
migrateModelStorage();
installDisplayScaling();

function DesktopWindow() {
  useLanguage();
  return new URLSearchParams(window.location.search).get('window') === 'px4-toolbox'
    ? <NativePx4Toolbox />
    : <App />;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <DesktopWindow />
  </React.StrictMode>
);
