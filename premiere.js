'use strict';

// Adapter for premiere-cinemas.com.
//
// Premiere is a Next.js SPA backed by a JSON API whose bodies are AES-256-CBC
// encrypted in BOTH directions: requests send { encryptedText }, responses
// return { encryptedData }. This module mirrors that so we can read showtimes
// and live seat maps exactly as the website does.

const crypto = require('crypto');
const { PREMIERE } = require('./config');
const { normalizeTitle } = require('./movies');

const KEY = Buffer.from(PREMIERE.aesKeyHex, 'hex');
const IV = Buffer.from(PREMIERE.aesIvHex, 'hex');

function encrypt(plaintext) {
  const c = crypto.createCipheriv('aes-256-cbc', KEY, IV);
  return c.update(plaintext, 'utf8', 'hex') + c.final('hex');
}

function decrypt(hex) {
  const d = crypto.createDecipheriv('aes-256-cbc', KEY, IV);
  return d.update(hex, 'hex', 'utf8') + d.final('utf8');
}

function baseHeaders(cinemaId) {
  return {
    'Content-Type': 'application/json',
    Authorization: PREMIERE.jwt,
    'x-cinema-source': '0',
    'x-cinema-destination': String(cinemaId || 0),
    'x-web-security': 'true',
  };
}

// The site's request interceptor wraps every payload as
// { encryptedText: encrypt(JSON.stringify({ country_id, ...data, isTheEncryptedText:true })) }.
function encryptedBody(data, cinemaId) {
  const envelope = {
    country_id: PREMIERE.countryId,
    ...data,
    isTheEncryptedText: true,
  };
  void cinemaId;
  return JSON.stringify({ encryptedText: encrypt(JSON.stringify(envelope)) });
}

async function apiGet(path) {
  const res = await fetch(PREMIERE.apiBase + path, { headers: baseHeaders(0) });
  if (!res.ok) throw new Error(`Premiere GET ${path} -> HTTP ${res.status}`);
  const json = await res.json();
  return json.encryptedData ? JSON.parse(decrypt(json.encryptedData)) : json;
}

// Network-level failures worth one more try (fetch throws; HTTP errors don't).
const TRANSIENT = new Set([
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN',
]);

async function fetchRetry(url, init, attempts = 2) {
  for (let i = 1; ; i++) {
    try {
      return await fetch(url, init);
    } catch (e) {
      if (i >= attempts || !TRANSIENT.has(e.cause && e.cause.code)) throw e;
      await new Promise((r) => setTimeout(r, 500 * i));
    }
  }
}

async function apiPost(path, data, cinemaId) {
  const res = await fetchRetry(PREMIERE.apiBase + path, {
    method: 'POST',
    headers: baseHeaders(cinemaId),
    body: encryptedBody(data, cinemaId),
  });
  if (!res.ok) throw new Error(`Premiere POST ${path} -> HTTP ${res.status}`);
  const json = await res.json();
  return json.encryptedData ? JSON.parse(decrypt(json.encryptedData)) : json;
}

// The movie catalogue is not fetched from the API: the Next.js homepage embeds
// the full now-showing list in its server-rendered flight payload, as escaped
// JSON records that open with `movie_unique_identifier` and carry `movie_title`
// later in the same object. Parsing that HTML costs one request and needs no
// extra endpoint. Exposed separately from the fetch for offline testing.
function parseCatalogue(html) {
  const un = html.replace(/\\"/g, '"');
  const re = /"movie_unique_identifier":"([0-9.]+)"/g;
  const hits = [];
  let m;
  while ((m = re.exec(un)) !== null) hits.push({ uuid: m[1], at: m.index });
  // Dedupe by normalized title: the payload repeats movies per section, and a
  // few titles appear under two uuids (e.g. AR/EN cuts sharing one name) that a
  // user could not tell apart anyway — first record wins.
  const byTitle = new Map();
  hits.forEach((hit, i) => {
    const end = i + 1 < hits.length ? hits[i + 1].at : un.length;
    const t = /"movie_title":"([^"]+)"/.exec(un.slice(hit.at, end));
    if (!t) return;
    const title = decodeTitle(t[1]);
    const key = normalizeTitle(title);
    if (!byTitle.has(key)) byTitle.set(key, { id: hit.uuid, title });
  });
  return [...byTitle.values()];
}

function decodeTitle(raw) {
  try {
    return JSON.parse(`"${raw}"`); // resolve \uXXXX etc. left in the payload
  } catch {
    return raw;
  }
}

async function fetchCatalogue() {
  const res = await fetch(`${PREMIERE.siteBase}/en`, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!res.ok) throw new Error(`Premiere GET homepage -> HTTP ${res.status}`);
  return parseCatalogue(await res.text());
}

// Return every session of `movie` ({ id, title } from the catalogue) on
// `isoDate` (YYYY-MM-DD), flattened across all cinemas into a uniform session
// shape the rest of the app understands.
async function fetchShowtimes(isoDate, movie) {
  const path =
    `/api/v1/hybrid/get-movie-show-times/${movie.id}` +
    `?fromDate=${isoDate}&lang_id=${PREMIERE.langId}`;
  const data = await apiGet(path);
  const sessions = [];
  for (const cinema of data.Records || []) {
    for (const group of cinema.cinemaShowTimes || []) {
      for (const s of group.movieDetailsData || []) {
        if (s.ss_start_date !== isoDate) continue;
        sessions.push({
          chain: 'premiere',
          cinemaId: s.cinema_id,
          cinemaName: s.cinema_name,
          screenId: s.screen_id,
          screenName: s.screen_name,
          ssId: s.ss_id,
          mdId: s.md_id,
          date: s.ss_start_date,
          time: s.ss_start_time,
          format: s.movie_experience,
        });
      }
    }
  }
  return sessions;
}

// Fetch the live seat grid for a single session (from fetchShowtimes()).
async function fetchSeatLayout(session) {
  return apiPost(
    '/api/external/seat-layout',
    {
      ss_id: session.ssId,
      cinema_id: session.cinemaId,
      md_id: session.mdId,
      screen_id: session.screenId,
    },
    session.cinemaId,
  );
}

// The deep link that drops the user on the seat-selection / payment page.
function checkoutUrl(session, lang = 'en') {
  return (
    `${PREMIERE.siteBase}/${lang}/seats/` +
    `${session.cinemaId}/${session.ssId}/${session.mdId}/${session.screenId}`
  );
}

module.exports = {
  fetchCatalogue,
  parseCatalogue,
  fetchShowtimes,
  fetchSeatLayout,
  checkoutUrl,
  encrypt,
  decrypt,
};
