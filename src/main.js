'use strict';
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { DB } = require('./db');

let win;
let db;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#0f172a',
    title: 'Vineland Clinical Suite',
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The embedded assessment forms are local files that reference each other
      // and load via iframe from the same app; relax web security so the parent
      // can read the iframe (same local origin) to harvest results. This is a
      // fully offline, local desktop app — no remote content is trusted.
      webSecurity: false,
      sandbox: false,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // win.webContents.openDevTools();
}

app.whenReady().then(() => {
  db = new DB(app.getPath('userData'));
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------- IPC ----------
function ok(data) { return { ok: true, data }; }
function err(e) { return { ok: false, error: e.message || String(e) }; }

ipcMain.handle('auth:status', async () => {
  try { return ok({ initialized: db.isInitialized(), unlocked: db.isUnlocked() }); }
  catch (e) { return err(e); }
});

ipcMain.handle('auth:createAccount', async (_e, { username, password }) => {
  try { await db.createAccount(username, password); await db.login(password); return ok(true); }
  catch (e) { return err(e); }
});

ipcMain.handle('auth:login', async (_e, { password }) => {
  try { const u = await db.login(password); return ok({ username: u }); }
  catch (e) { return err(e); }
});

ipcMain.handle('auth:lock', async () => { try { db.lock(); return ok(true); } catch (e) { return err(e); } });

function guard() { if (!db.isUnlocked()) throw new Error('LOCKED'); }

ipcMain.handle('patients:list', async (_e, { search }) => { try { guard(); return ok(db.listPatients(search || '')); } catch (e) { return err(e); } });
ipcMain.handle('patients:get', async (_e, { id }) => { try { guard(); return ok(db.getPatient(id)); } catch (e) { return err(e); } });
ipcMain.handle('patients:add', async (_e, p) => { try { guard(); return ok(db.addPatient(p)); } catch (e) { return err(e); } });
ipcMain.handle('patients:update', async (_e, { id, patient }) => { try { guard(); return ok(db.updatePatient(id, patient)); } catch (e) { return err(e); } });
ipcMain.handle('patients:delete', async (_e, { id }) => { try { guard(); return ok(db.deletePatient(id)); } catch (e) { return err(e); } });

ipcMain.handle('sessions:create', async (_e, { patientId, examiner, sessionDate }) => { try { guard(); return ok(db.createSession(patientId, examiner, sessionDate)); } catch (e) { return err(e); } });
ipcMain.handle('sessions:list', async (_e, { patientId }) => { try { guard(); return ok(db.listSessions(patientId)); } catch (e) { return err(e); } });

ipcMain.handle('results:save', async (_e, r) => { try { guard(); return ok(db.saveScaleResult(r)); } catch (e) { return err(e); } });
ipcMain.handle('results:forSession', async (_e, { sessionId }) => { try { guard(); return ok(db.resultsForSession(sessionId)); } catch (e) { return err(e); } });
ipcMain.handle('results:forPatient', async (_e, { patientId }) => { try { guard(); return ok(db.resultsForPatient(patientId)); } catch (e) { return err(e); } });

ipcMain.handle('report:save', async (_e, { sessionId, patientId, html, text }) => { try { guard(); return ok(db.saveFinalReport(sessionId, patientId, html, text)); } catch (e) { return err(e); } });
ipcMain.handle('report:get', async (_e, { sessionId }) => { try { guard(); return ok(db.getFinalReport(sessionId)); } catch (e) { return err(e); } });

ipcMain.handle('stats:get', async () => { try { guard(); return ok(db.stats()); } catch (e) { return err(e); } });

ipcMain.handle('assessment:path', async (_e, { key }) => {
  const p = path.join(__dirname, 'assessments', `${key}.html`);
  return ok(fs.existsSync(p) ? p : null);
});

ipcMain.handle('backup:create', async () => {
  try {
    guard();
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'حفظ نسخة احتياطية (غير مشفرة)',
      defaultPath: `vineland-backup-${new Date().toISOString().slice(0, 10)}.sqlite`,
      filters: [{ name: 'SQLite Database', extensions: ['sqlite'] }],
    });
    if (canceled || !filePath) return ok(null);
    db.exportDecrypted(filePath);
    return ok(filePath);
  } catch (e) { return err(e); }
});

ipcMain.handle('file:saveText', async (_e, { defaultName, content }) => {
  try {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: defaultName || 'report.html',
      filters: [{ name: 'HTML', extensions: ['html'] }, { name: 'All', extensions: ['*'] }],
    });
    if (canceled || !filePath) return ok(null);
    fs.writeFileSync(filePath, content, 'utf8');
    return ok(filePath);
  } catch (e) { return err(e); }
});
