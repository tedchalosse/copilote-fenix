'use strict';
// Lecture de l'écran du MCDU du Fenix.
// Le Fenix envoie chaque écran sous forme XML : <title>, 13 <line>, <scratchpad>.
// Les lettres minuscules a c g m w y (couleurs) et s l (taille) sont des codes de mise en forme :
// tout le texte réel du MCDU est en majuscules, on peut donc les retirer sans perte.

const FORMAT_CODES = /[acgmwysl]/g;
const SPECIAL = { '#': '-', '&': 'Δ', '¤': '↑', '¥': '↓', '¢': '→', '£': '←' };

function decodeEntities(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

function stripCodes(raw) {
  const text = decodeEntities(raw || '').replace(FORMAT_CODES, '');
  return text.replace(/[#&¤¥¢£]/g, (c) => SPECIAL[c] || c);
}

function tagContents(xml, tag) {
  const out = [];
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>|<${tag}(?:\\s[^>]*)?/>`, 'g');
  let m;
  while ((m = re.exec(xml))) out.push(m[1] || '');
  return out;
}

/** Transforme le XML d'un écran en { title, lines[13], scratchpad } (texte brut). */
function parseScreen(xml) {
  if (!xml || typeof xml !== 'string') return null;
  const title = tagContents(xml, 'title')[0];
  const lines = tagContents(xml, 'line').map(stripCodes);
  while (lines.length < 13) lines.push('');
  const scratch = tagContents(xml, 'scratchpad')[0];
  return {
    title: stripCodes(title || '').trim(),
    lines: lines.slice(0, 13),
    scratchpad: stripCodes(scratch || '').trim(),
  };
}

function isFlightPlanPage(screen) {
  if (!screen) return false;
  const t = screen.title.replace(/\s+/g, ' ');
  // Titre typique : "FROM   AFR7712" ou ligne d'en-tête "FROM" + colonnes TIME SPD/ALT
  const head = (screen.lines[0] || '') + ' ' + t;
  return /\bFROM\b/.test(head) && !/\bDIR\b/.test(t) || /F-PLN/.test(t);
}

const TIME_RE = /\b([0-2]\d)([0-5]\d)\b/; // HHMM (UTC)
const ALT_RE = /(FL\s?\d{2,3}|\b\d{3,5}\b)\s*$/;

/** Cherche dans un écran F-PLN les points (T/D), (S/C), (DECEL), (T/C). */
function findPseudoWaypoints(screen) {
  const found = [];
  if (!screen) return found;
  screen.lines.forEach((line, idx) => {
    const m = line.match(/\((T\/D|S\/C|DECEL|T\/C|S\/D)\)/);
    if (!m) return;
    const rest = line.slice(m.index + m[0].length);
    const time = rest.match(TIME_RE);
    const alt = rest.trim().match(ALT_RE);
    found.push({
      kind: m[1],
      lineIndex: idx,
      utc: time ? { h: Number(time[1]), m: Number(time[2]) } : null,
      alt: alt ? normalizeAlt(alt[1]) : null,
      raw: line,
    });
  });
  return found;
}

/** Les niveaux affichés à droite des lignes de points (pour trouver le palier visé après un (S/C)). */
function waypointAltitudes(screen) {
  if (!screen) return [];
  return screen.lines
    .map((line, idx) => {
      const alt = line.trim().match(/(FL\s?\d{2,3})\s*$/);
      return alt ? { lineIndex: idx, alt: normalizeAlt(alt[1]) } : null;
    })
    .filter(Boolean);
}

function normalizeAlt(s) {
  if (!s) return null;
  const t = s.replace(/\s/g, '');
  if (/^FL\d+$/.test(t)) return Number(t.slice(2)) * 100;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Minutes entre l'heure UTC du simulateur (secondes depuis minuit) et une heure HHMM du MCDU. */
function minutesUntil(utc, zuluSeconds) {
  if (!utc || !Number.isFinite(zuluSeconds)) return null;
  const target = utc.h * 60 + utc.m;
  const now = zuluSeconds / 60;
  let diff = target - now;
  if (diff < -720) diff += 1440; // passage de minuit
  if (diff > 720) diff -= 1440;
  return diff;
}

/** Repère sur quelle touche de ligne (LSK) se trouve un mot : lignes 1..12 → LSK1..6, gauche/droite. */
function findLsk(screen, word) {
  if (!screen) return null;
  for (let i = 1; i <= 12; i++) {
    const line = screen.lines[i - 1] || '';
    const pos = line.indexOf(word);
    if (pos >= 0) {
      const row = Math.ceil(i / 2);
      const side = pos >= 12 ? 'R' : 'L';
      return `LSK${row}${side}`;
    }
  }
  return null;
}

// Page PERF APPR : QNH, TEMP, MAG WIND (colonne de gauche), FINAL, MDA/BARO, DH/RADIO (colonne de droite).
// Rangées : lines[2k] = libellés, lines[2k+1] = valeurs (k = 0 à 5). Un champ vide montre des cases [ ] ou des tirets.
function isPerfApprPage(screen) {
  return !!screen && /\bAPPR\b/.test(screen.title) && !/ACTIVATE/.test(screen.title);
}
function parsePerfAppr(screen) {
  if (!isPerfApprPage(screen)) return null;
  const L = screen.lines;
  const left = (s) => String(s || '').trim().split(/\s{2,}|\s(?=\S{1,8}\s*$)/)[0].trim();
  const right = (s) => { const t = String(s || '').trim().split(/\s+/); return t.length > 1 ? t[t.length - 1] : ''; };
  const empty = (v) => !v || /[\[\]_]/.test(v) || /^-+$/.test(v) || /^\*?$/.test(v);
  const num = (v) => { const m = /-?\d+(\.\d+)?/.exec(v || ''); return m ? Number(m[0]) : null; };
  const firstTok = (s) => String(s || '').trim().split(/\s+/)[0] || '';
  const qRaw = firstTok(L[1]);
  let qnh = empty(qRaw) ? null : num(qRaw);
  if (qnh != null && qnh < 40) qnh = Math.round(qnh * 33.8639); // saisie en inHg
  const tRaw = firstTok(L[3]);
  const wRaw = firstTok(L[5]);
  const wm = /(\d{1,3})\D{0,2}\/\s*(\d{1,3})/.exec(wRaw);
  const fin = right(L[1]);
  const mda = right(L[3]), dh = right(L[5]);
  return {
    qnh, temp: empty(tRaw) ? null : num(tRaw),
    wind: empty(wRaw) || !wm ? null : { dir: Number(wm[1]), kt: Number(wm[2]) },
    final: empty(fin) ? null : fin,
    mda: empty(mda) || /^NO$/.test(mda) ? null : mda, dh: empty(dh) ? null : dh,
    raw: { qnh: qRaw, temp: tRaw, wind: wRaw, final: fin, mda, dh },
  };
}

module.exports = {
  isPerfApprPage, parsePerfAppr,
  stripCodes,
  parseScreen,
  isFlightPlanPage,
  findPseudoWaypoints,
  waypointAltitudes,
  minutesUntil,
  findLsk,
  normalizeAlt,
};
