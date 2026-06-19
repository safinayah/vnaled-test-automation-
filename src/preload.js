'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);

contextBridge.exposeInMainWorld('api', {
  auth: {
    status: () => invoke('auth:status'),
    createAccount: (username, password) => invoke('auth:createAccount', { username, password }),
    login: (password) => invoke('auth:login', { password }),
    lock: () => invoke('auth:lock'),
  },
  patients: {
    list: (search) => invoke('patients:list', { search }),
    get: (id) => invoke('patients:get', { id }),
    add: (p) => invoke('patients:add', p),
    update: (id, patient) => invoke('patients:update', { id, patient }),
    remove: (id) => invoke('patients:delete', { id }),
  },
  sessions: {
    create: (patientId, examiner, sessionDate) => invoke('sessions:create', { patientId, examiner, sessionDate }),
    list: (patientId) => invoke('sessions:list', { patientId }),
  },
  results: {
    save: (r) => invoke('results:save', r),
    forSession: (sessionId) => invoke('results:forSession', { sessionId }),
    forPatient: (patientId) => invoke('results:forPatient', { patientId }),
  },
  report: {
    save: (sessionId, patientId, html, text) => invoke('report:save', { sessionId, patientId, html, text }),
    get: (sessionId) => invoke('report:get', { sessionId }),
  },
  stats: { get: () => invoke('stats:get') },
  assessmentPath: (key) => invoke('assessment:path', { key }),
  backup: () => invoke('backup:create'),
  saveText: (defaultName, content) => invoke('file:saveText', { defaultName, content }),
});
