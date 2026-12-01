import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { APP_CONFIG } from './config/app';
import { getDB } from './db/db';
import { setThumbnailer } from './services/photos';
import { setRenderer } from './services/backup/exporter';
import { runStartupIntegrityCheck } from './services/recovery';
import { getSettings } from './services/settings';
import { browserRenderer, browserThumbnailer } from './lib/image';
import { applyTheme } from './lib/theme';
import { errorInfo, log } from './lib/logger';
import { useAppState } from './state/appState';

document.title = APP_CONFIG.name;
setThumbnailer(browserThumbnailer);
setRenderer(browserRenderer);

async function boot() {
  const root = createRoot(document.getElementById('root')!);
  try {
    // Open (and migrate) the database before rendering anything that reads it.
    await getDB().open();
  } catch (err) {
    log('error', 'db.open_failed', errorInfo(err));
    root.render(<FatalStorage error={err as Error} />);
    return;
  }
  getDB().on('versionchange', () => {
    // Another tab upgraded the schema. Close so it can proceed; ask to reload.
    getDB().close();
    alert(`${APP_CONFIG.name} was updated in another window. Reload to continue.`);
    return false;
  });
  try {
    applyTheme((await getSettings()).theme);
  } catch {
    applyTheme('system');
  }
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  // Non-destructive integrity check after first paint.
  try {
    useAppState.getState().setIntegrity(await runStartupIntegrityCheck());
  } catch (err) {
    log('error', 'integrity.failed', errorInfo(err));
  }
}

function FatalStorage({ error }: { error: Error }) {
  return (
    <div style={{ padding: 24, fontFamily: 'system-ui', maxWidth: 560, margin: '0 auto' }}>
      <h1 style={{ fontSize: 22, fontWeight: 700 }}>{APP_CONFIG.name} cannot open its storage</h1>
      <p style={{ marginTop: 12 }}>
        The browser refused access to local storage ({error.name}). This happens in Private Browsing, when storage is disabled, or when the device is out
        of space. Your previously saved data has not been deleted by {APP_CONFIG.name}.
      </p>
      <p style={{ marginTop: 12 }}>Close other tabs of this app, leave Private Browsing, free some space, and reopen the app.</p>
    </div>
  );
}

void boot();
