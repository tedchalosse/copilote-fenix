'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const channels = ['status', 'bubble', 'phase', 'pending', 'view', 'mcdu', 'checklist', 'checklists', 'settings', 'atc', 'voice:progress', 'voice:ptt', 'speak', 'speech:status', 'update', 'approach-monitor','charts:state','a350:state','a350:actions','a350:manual','speech:reset','assist:state','ifly:state'];

contextBridge.exposeInMainWorld('copilote', {
  on(channel, fn) {
    if (!channels.includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => fn(payload));
  },
  assistStatus:()=>ipcRenderer.invoke('assist:status'),
  assistImport:args=>ipcRenderer.invoke('assist:import',args),
  assistClear:()=>ipcRenderer.invoke('assist:clear'),
  assistMonitor:enable=>ipcRenderer.invoke('assist:monitor',enable),
  assistRead:()=>ipcRenderer.invoke('assist:read'),
  assistFms:value=>ipcRenderer.invoke('assist:fms',value),
  cmd: (c) => ipcRenderer.invoke('cmd', c),
  confirmA350:()=>ipcRenderer.invoke('a350:confirmV2'),
  exportA350:()=>ipcRenderer.invoke('a350:diagnostic'),
  enableA350Ground:()=>ipcRenderer.invoke('a350:groundEnable'),
  stopA350Ground:()=>ipcRenderer.invoke('a350:groundStop'),
  testA350Ground:on=>ipcRenderer.invoke('a350:groundTest',on),
  confirmA350Ground:yes=>ipcRenderer.invoke('a350:groundVisual',yes),
  prepareA350Ground:()=>ipcRenderer.invoke('a350:groundPrepare'),
  a350ManualBefore:kind=>ipcRenderer.invoke('a350:manualBefore',kind),
  a350ManualAfter:()=>ipcRenderer.invoke('a350:manualAfter'),
  a350ManualCancel:()=>ipcRenderer.invoke('a350:manualCancel'),
  answer: (yes) => ipcRenderer.invoke('answer', yes),
  debrief:()=>ipcRenderer.invoke('debrief:get'),
  chartsChoose:()=>ipcRenderer.invoke('charts:choose'), chartsClear:()=>ipcRenderer.invoke('charts:clear'), chartsStatus:()=>ipcRenderer.invoke('charts:status'),
  startChecklist: (id) => ipcRenderer.invoke('checklist:start', id),
  checklistAnswer: (input) => ipcRenderer.invoke('checklist:answer',input),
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
  openAzureGuide: (page) => ipcRenderer.invoke('speech:guide', page),
  installLocalVoice: () => ipcRenderer.invoke('speech:localInstall'),
  cancelLocalVoice: () => ipcRenderer.invoke('speech:localCancel'),
  voiceDownload: () => ipcRenderer.invoke('voice:download'),
  voiceChoose: () => ipcRenderer.invoke('voice:choose'),
});
