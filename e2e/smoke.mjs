import { chromium, devices } from 'playwright';
// Smoke test against `npm run preview`. Requires: npm i -D playwright && npx playwright install chromium
// Run: node e2e/smoke.mjs   (CHROME_PATH=... to use an installed Chrome)
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const out = (n) => path.join(HERE, 'shots', `${n}.png`);
const log = (...a) => console.log('✔', ...a);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [];

const ctx = await browser.newContext({ ...devices['iPhone 13'], acceptDownloads: true, browserName: undefined });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto(BASE);
await page.getByText('No projects yet').waitFor();
await page.screenshot({ path: out('01-empty') });
await page.getByRole('button', { name: 'New project' }).click();
await page.waitForURL(/\/edit\?new=1/);
await page.getByLabel('Project name').fill('I-35 Bridge 0412');
await page.getByLabel('Structure ID').fill('NBI 0412');
await page.getByLabel('General notes').fill('Routine inspection, north abutment first.');
await page.locator('text=All changes saved locally >> visible=true').waitFor();
log('project created + autosaved');
await page.screenshot({ path: out('02-project-edit'), fullPage: true });
await page.getByRole('link', { name: 'Go to photos' }).click();

// Import two real JPEGs through the import input
await page.locator('input[type=file][multiple][accept*="image"]').setInputFiles([path.join(HERE, 'test0.jpg'), path.join(HERE, 'test1.jpg')]);
await page.getByText('2 photos saved on this device').waitFor();
await page.locator('ul li img').nth(1).waitFor();
log('2 photos imported with thumbnails');
await page.screenshot({ path: out('03-gallery') });

await page.locator('ul li a').first().click();
const desc = page.getByLabel('Description');
await desc.fill('Spall at girder 4, exposed rebar');
await page.getByLabel('Location on structure').fill('Span 2, Girder 4');
await page.waitForTimeout(800);
await page.screenshot({ path: out('04-photo-detail'), fullPage: true });
const url = page.url();

// Simulate app kill: close the page entirely, open a fresh one at "/"
await page.close();
const p2 = await ctx.newPage();
p2.on('pageerror', (e) => errors.push(e.message));
await p2.goto(BASE + '/');
await p2.waitForURL(url, { timeout: 5000 });
const v = await p2.getByLabel('Description').inputValue();
if (v !== 'Spall at girder 4, exposed rebar') throw new Error('description lost: ' + v);
log('after close/reopen: route restored to photo and description persisted');

// Backup
await p2.goto(BASE + '/backup');
await p2.getByText('Need backup').waitFor();
await p2.screenshot({ path: out('05-backup-center'), fullPage: true });
await p2.getByRole('button', { name: 'Back up', exact: true }).first().click();
await p2.getByText(/Backup generated/).waitFor();
await p2.screenshot({ path: out('06-backup-dialog') });
const [dl] = await Promise.all([p2.waitForEvent('download'), p2.getByRole('button', { name: 'Download' }).click()]);
const file = path.join(HERE, dl.suggestedFilename());
await dl.saveAs(file);
log('downloaded', dl.suggestedFilename());
await p2.getByText('Saved? Not verified').waitFor();
await p2.locator('dialog input[type=file]').setInputFiles(file);
await p2.getByText(/Verified: \d+ files read back/).waitFor();
await p2.screenshot({ path: out('07-verified') });
log('backup verified by reading the file back');
await p2.getByRole('button', { name: 'Done' }).click();

// Python validator on the real browser-produced package
const { execSync } = await import('node:child_process');
console.log(execSync(`python3 ${path.join(HERE, '..', 'tools', 'validate_photolog.py')} "${file}"`).toString());

// Restore on a "new device" (fresh storage)
const ctx2 = await browser.newContext({ ...devices['iPad (gen 7) landscape'] });
const q = await ctx2.newPage();
q.on('pageerror', (e) => errors.push(e.message));
await q.goto(BASE + '/backup');
await q.getByRole('button', { name: 'Restore backup…' }).click();
await q.locator('input[type=file]').last().setInputFiles(file);
await q.getByRole('button', { name: 'Restore selected' }).waitFor();
await q.screenshot({ path: out('08-restore-preview'), fullPage: true });
await q.getByRole('button', { name: 'Restore selected' }).click();
await q.getByRole('link', { name: 'open project' }).click();
await q.locator('ul li img').nth(1).waitFor();
await q.locator('ul li a').first().click();
const rv = await q.getByLabel('Description').inputValue();
if (rv !== 'Spall at girder 4, exposed rebar') throw new Error('restored description wrong: ' + rv);
await q.waitForTimeout(500);
await q.screenshot({ path: out('09-ipad-split') });
log('restored on fresh device; iPad split view');

// Offline
const ctx3 = await browser.newContext();
const o = await ctx3.newPage();
await o.goto(BASE);
await o.waitForFunction(() => navigator.serviceWorker?.controller || navigator.serviceWorker.ready.then(() => true), null, { timeout: 15000 });
await o.reload();
await o.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
await ctx3.setOffline(true);
await o.reload();
await o.getByText('No projects yet').waitFor();
await o.getByRole('button', { name: 'New project' }).click();
await o.waitForURL(/edit/);
await o.goto(BASE + '/');
await o.getByText('New project', { exact: true }).last().waitFor();
log('offline: app shell loads from service worker and projects can be created');

// Cold deep link with no service worker: GitHub Pages serves 404.html, which must boot the app.
const ctx4 = await browser.newContext();
const d = await ctx4.newPage();
d.on('pageerror', (e) => errors.push(e.message));
const resp = await d.goto(BASE + '/projects/00000000-0000-4000-8000-000000000000');
await d.getByText('This project is not available').waitFor();
log(`cold deep link: HTTP ${resp.status()} from host, app still booted and routed`);

console.log('page errors:', errors.length ? errors : 'none');
await browser.close();
