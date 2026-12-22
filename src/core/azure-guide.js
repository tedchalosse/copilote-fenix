'use strict';
// Exact Microsoft destinations only. No user-supplied URL, credentials,
// region, resource identifier or query string may reach the shell.
const pages = Object.freeze({
  portal: 'https://portal.azure.com/',
  docs: 'https://learn.microsoft.com/fr-fr/azure/ai-services/speech-service/get-started-text-to-speech',
  pricing: 'https://azure.microsoft.com/fr-fr/pricing/details/speech/',
});
async function openGuidePage(page, openExternal) {
  if (typeof page !== 'string' || !Object.hasOwn(pages, page) || typeof openExternal !== 'function') return { ok:false };
  try { await openExternal(pages[page]); return { ok:true }; }
  catch { return { ok:false }; }
}
module.exports = { openGuidePage };
