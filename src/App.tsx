import { useEffect, useRef } from 'react';
import { BrowserRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { getDB } from './db/db';
import { Layout } from './components/Layout';
import { Dashboard } from './pages/Dashboard';
import { ProjectEdit } from './pages/ProjectEdit';
import { Workspace } from './pages/Workspace';
import { BackupCenter } from './pages/BackupCenter';
import { Settings } from './pages/Settings';

/**
 * Persists the current project/photo route to IndexedDB and, on a cold start at
 * "/", reopens it. This restores the user's project and photo selection after
 * the OS kills the app.
 */
function RouteMemory() {
  const loc = useLocation();
  const nav = useNavigate();
  const restored = useRef(false);

  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    if (loc.pathname !== '/') return;
    void (async () => {
      const row = await getDB().settings.get('lastRoute');
      const route = typeof row?.value === 'string' ? row.value : null;
      const m = route?.match(/^\/projects\/([0-9a-f-]{36})/);
      if (!route || !m) return;
      const p = await getDB().projects.get(m[1]!);
      if (p && (p.status === 'active' || p.status === 'archived')) nav(route, { replace: false });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const path = loc.pathname;
    if (path.startsWith('/projects/') || path === '/') {
      void getDB().settings.put({ key: 'lastRoute', value: path }).catch(() => undefined);
    }
  }, [loc.pathname]);
  return null;
}

/** "/" locally and on Cloudflare; "/<RepoName>" on a GitHub Pages project site. */
const ROUTER_BASENAME = import.meta.env.BASE_URL.replace(/\/$/, '') || '/';

export function App() {
  return (
    <BrowserRouter basename={ROUTER_BASENAME}>
      <RouteMemory />
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Dashboard />} />
          <Route path="projects/:projectId" element={<Workspace />} />
          <Route path="projects/:projectId/photos/:photoId" element={<Workspace />} />
          <Route path="projects/:projectId/edit" element={<ProjectEdit />} />
          <Route path="backup" element={<BackupCenter />} />
          <Route path="settings" element={<Settings />} />
          <Route path="*" element={<Dashboard />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
