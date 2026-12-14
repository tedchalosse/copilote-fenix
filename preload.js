'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const channels = ['status', 'bubble', 'phase', 'pending', 'view', 'mcdu', 'checklist', 'checklists', 'settings', 'atc', 'voice:progress', 'voice:ptt', 'speak', 'speech:status', 'update'];

contextBridge.exposeInMainWorld('copilote', {
  on(channel, fn) {
    if (!channels.includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => fn(payload));
  },
  cmd: (c) => ipcRenderer.invoke('cmd', c),
  pmdgCommand: (key, value) => ipcRenderer.invoke('pmdg:command', key, value),
  setPmdgSpeeds: (v1, vr) => ipcRenderer.invoke('pmdg:speeds', v1, vr),
  answer: (yes) => ipcRenderer.invoke('answer', yes),
  startChecklist: (id) => ipcRenderer.invoke('checklist:start', id),
  checklistAnswer: () => ipcRenderer.invoke('checklist:answer'),
  stopChecklist: () => ipcRenderer.invoke('checklist:stop'),
  updateSettings: (s) => ipcRenderer.invoke('settings:update', s),
  cancelFlight: () => ipcRenderer.invoke('flight:cancel'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  changelog: () => ipcRenderer.invoke('changelog'),
  startDemo: () => ipcRenderer.invoke('demo:start'),
  stopDemo: () => ipcRenderer.invoke('demo:stop'),
  openLog: () => ipcRenderer.invoke('log:open'),
  logLine: (m) => ipcRenderer.invoke('log:line', m),
  voiceStatus: () => ipcRenderer.invoke('voice:status'),
  speechStatus: () => ipcRenderer.invoke('speech:status'),
  speechTest: () => ipcRenderer.invoke('speech:test'),
  voiceDownload: () => ipcRenderer.invoke('voice:download'),
  voiceChoose: () => ipcRenderer.invoke('voice:choose'),
});
