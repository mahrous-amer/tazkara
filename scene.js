'use strict';

// Adapter for district5.scenecinemas.com (Scene Cinemas, District 5).
//
// Scene is server-rendered. Its date tabs call a jQuery endpoint that returns an
// HTML fragment of showtimes for one "business day":
//   GET /movie-details/<slug>.html?business_day=DD-MM-YYYY&ajax=1
// Each showtime is <a class="<format>" href=".../showtime-<id>">TIME</a>.
//
// Scene DOES expose an anonymous seat map, on the booking page:
//   GET  /booking-<id>            -> HTML carrying showtime_id/order_id/hall_id + CSRF
//   POST /seat-plan               -> JSON list of grid cells (free/occupied + labels)
// The booking page (`/booking-<id>`) is also the seat-selection + payment entry.

const { SCENE } = require('./config');

const FORMAT_LABEL = {
  imax: 'IMAX',
  vip: 'VIP',
  premiere: 'PREMIERE',
  standard: 'Standard',
  deluxe: 'Deluxe',
};

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';

function toSceneDate(isoDate) {
  const [y, m, d] = isoDate.split('-');
  return `${d}-${m}-${y}`;
}

// The homepage lists every current movie as
//   <a href=".../movie-details/<slug>.html" title="<Title>">
// so one request yields the catalogue. Exposed separately for offline testing.
function parseCatalogue(html) {
  const bySlug = new Map();
  const re = /movie-details\/([a-z0-9-]+)\.html"\s+title="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    if (!bySlug.has(m[1])) bySlug.set(m[1], { id: m[1], title: m[2].replace(/\s+/g, ' ').trim() });
  }
  return [...bySlug.values()];
}

async function fetchCatalogue() {
  const res = await fetch(`${SCENE.siteBase}/`, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`Scene GET homepage -> HTTP ${res.status}`);
  return parseCatalogue(await res.text());
}

// `movie` is an { id, title } catalogue entry; `id` is the site's URL slug.
async function fetchShowtimes(isoDate, movie) {
  const detailsUrl = `${SCENE.siteBase}/movie-details/${movie.id}.html`;
  const url = `${detailsUrl}?business_day=${toSceneDate(isoDate)}&ajax=1`;
  const jar = await primeSession(detailsUrl);
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      'X-Requested-With': 'XMLHttpRequest',
      Referer: detailsUrl,
      Cookie: jar,
    },
  });
  if (!res.ok) throw new Error(`Scene GET showtimes -> HTTP ${res.status}`);
  return parseShowtimes(await res.text(), isoDate);
}

async function primeSession(detailsUrl) {
  const res = await fetch(detailsUrl, { headers: { 'User-Agent': UA } });
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return raw.map((c) => c.split(';')[0]).join('; ');
}

function parseShowtimes(html, isoDate) {
  const sessions = [];
  const re =
    /<a\s+class="([^"]*)"\s+href="([^"]*\/showtime-([a-z0-9]+))"[^>]*>\s*([0-9]{1,2}:[0-9]{2}\s*[AP]M)/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const cls = m[1].trim().toLowerCase();
    const showtimeId = m[3];
    sessions.push({
      chain: 'scene',
      cinemaName: 'Scene District 5',
      screenName: FORMAT_LABEL[cls] || cls || 'Standard',
      showtimeId,
      format: FORMAT_LABEL[cls] || cls || 'Standard',
      date: isoDate,
      time: to24h(m[4]),
      time12: m[4].replace(/\s+/g, ' ').trim(),
      soldOut: /soldout/i.test(m[1]),
      // The booking page is the seat-selection + payment entry point.
      checkoutUrl: `${SCENE.siteBase}/booking-${showtimeId}`,
    });
  }
  return sessions;
}

// Fetch the live seat plan for a Scene session. Returns the raw cell list (for
// seats.normalizeScene) or throws. The booking page mints a fresh order_id and
// CSRF token per visit, so we scrape them and echo them straight back.
async function fetchSeatPlan(session) {
  const bookingUrl = `${SCENE.siteBase}/booking-${session.showtimeId}`;
  const page = await fetch(bookingUrl, { headers: { 'User-Agent': UA } });
  if (!page.ok) throw new Error(`Scene GET booking -> HTTP ${page.status}`);
  const html = await page.text();
  const cookies = (page.headers.getSetCookie ? page.headers.getSetCookie() : [])
    .map((c) => c.split(';')[0])
    .join('; ');

  const grab = (k) => (new RegExp(`${k}\\s*=\\s*"([^"]+)"`).exec(html) || [])[1];
  const showtimeId = grab('showtime_id');
  const orderId = grab('order_id');
  const hallId = grab('hall_id');
  const csrf = (/X-CSRF-TOKEN'\s*:\s*'([^']+)'/.exec(html) || [])[1];
  if (!showtimeId || !orderId || !hallId || !csrf) {
    throw new Error('Scene booking page missing seat-plan parameters');
  }

  const res = await fetch(`${SCENE.siteBase}/seat-plan`, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      'X-CSRF-TOKEN': csrf,
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: bookingUrl,
      Cookie: cookies,
    },
    body: new URLSearchParams({ showtime_id: showtimeId, order_id: orderId, hall_id: hallId }),
  });
  if (!res.ok) throw new Error(`Scene POST seat-plan -> HTTP ${res.status}`);
  const json = await res.json();
  return json.data || [];
}

function to24h(t) {
  const mt = /(\d{1,2}):(\d{2})\s*([AP])M/i.exec(t);
  if (!mt) return t;
  let h = parseInt(mt[1], 10);
  const pm = mt[3].toUpperCase() === 'P';
  if (h === 12) h = pm ? 12 : 0;
  else if (pm) h += 12;
  return `${String(h).padStart(2, '0')}:${mt[2]}`;
}

module.exports = { fetchCatalogue, parseCatalogue, fetchShowtimes, fetchSeatPlan };
