#!/usr/bin/env node
'use strict';

// tazkara — cinema availability & checkout-link helper (Premiere & Scene, Cairo).
//
// Usage:
//   node tazkara.js [--movie "The Odyssey"] [--date tue] [--seats 2]
//                   [--cinema "Plaza"] [--chain premiere|scene|both]
//                   [--time 18] [--lang en] [--json]
//   node tazkara.js --movies            # list what each chain is showing
//
// Scrapes premiere-cinemas.com and district5.scenecinemas.com for the requested
// movie (resolved against each chain's live catalogue by fuzzy title match),
// reports availability for the requested day, reads each chain's live seat map
// to pick the best contiguous seats, suggests a cinema when none is given, and
// prints the ready-to-open checkout/payment deep link. It never logs in,
// reserves inventory, or pays — the final human step stays with the human.

const premiere = require('./premiere');
const scene = require('./scene');
const { matchMovie } = require('./movies');
const { normalizePremiere, normalizeScene, pickBestSeats, countFree } = require('./seats');
const { resolveDate, weekdayName } = require('./dates');
const { DEFAULT_MOVIE, rankFormat } = require('./config');

function parseArgs(argv) {
  const opts = {
    movie: DEFAULT_MOVIE, listMovies: false,
    date: 'tuesday', seats: 2, cinema: null, chain: 'both', time: null, lang: 'en', json: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case '--movie': opts.movie = next(); break;
      case '--movies': opts.listMovies = true; break;
      case '--date': opts.date = next(); break;
      case '--seats': opts.seats = parseInt(next(), 10); break;
      case '--cinema': opts.cinema = next(); break;
      case '--chain': opts.chain = String(next()).toLowerCase(); break;
      case '--time': opts.time = next(); break;
      case '--lang': opts.lang = next(); break;
      case '--json': opts.json = true; break;
      case '--help': case '-h': opts.help = true; break;
      default: throw new Error(`Unknown argument: ${a} (see --help)`);
    }
  }
  return opts;
}

const HELP = `tazkara — cinema ticket helper for Premiere Cinemas & Scene Cinemas (Cairo)

  node tazkara.js [options]

  --movie <t>    movie title, fuzzy-matched against each chain's
                 live catalogue                                  (default: "${DEFAULT_MOVIE}")
  --movies       list the movies each chain currently shows, then exit
  --date <d>     tuesday | tomorrow | 2026-08-18 | 18-08-2026   (default: tuesday)
  --seats <n>    party size                                     (default: 2)
  --cinema <s>   restrict to cinemas whose name contains <s>    (e.g. "Plaza")
  --chain <c>    premiere | scene | both                        (default: both)
  --time <t>     only sessions whose start hour/prefix matches  (e.g. 18 or 18:15)
  --lang <l>     en | ar (Premiere checkout links)              (default: en)
  --json         print structured JSON instead of a report
`;

function matchCinema(session, needle) {
  if (!needle) return true;
  return session.cinemaName.toLowerCase().includes(needle.toLowerCase());
}

function matchTime(session, needle) {
  if (!needle) return true;
  return session.time.startsWith(needle) || session.time.startsWith(needle.padStart(2, '0'));
}

// Minutes since the start of the *cinema day* (~06:00). Post-midnight shows
// (00:00–05:59) belong to the tail of the previous evening's programme, so they
// sort AFTER the late-evening shows rather than jumping to the top.
function cinemaDayMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const mins = h * 60 + m;
  return mins < 6 * 60 ? mins + 24 * 60 : mins;
}

// Display/candidate ordering: best format first, then chronological within the
// cinema day. Final tie-break by availability happens in suggestSeated.
function byPreference(a, b) {
  const r = rankFormat(b.format) - rankFormat(a.format);
  if (r !== 0) return r;
  return cinemaDayMinutes(a.time) - cinemaDayMinutes(b.time);
}

async function gatherSessions(isoDate, resolved) {
  const jobs = [];
  if (resolved.premiere) {
    jobs.push(premiere.fetchShowtimes(isoDate, resolved.premiere).catch((e) => { warn('Premiere', e); return []; }));
  }
  if (resolved.scene) {
    jobs.push(scene.fetchShowtimes(isoDate, resolved.scene).catch((e) => { warn('Scene', e); return []; }));
  }
  const results = await Promise.all(jobs);
  return results.flat();
}

function warn(label, err) {
  // undici reports every network failure as a bare "fetch failed"; the useful
  // part (timeout, DNS, reset) lives on err.cause.
  const why = err.cause ? `${err.message} (${err.cause.code || err.cause.message})` : err.message;
  note(`${label} lookup failed: ${why}`);
}

// How many seat maps to fetch at once. Firing a whole tier in parallel (50+
// requests) overwhelms the per-cinema Premiere API hosts and they stop
// accepting connections (UND_ERR_CONNECT_TIMEOUT).
const SEAT_CONCURRENCY = 6;

// Promise.all over `items`, but with at most `limit` calls of `fn` in flight.
// Results keep the input order.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function note(msg) {
  process.stderr.write(`  ! ${msg}\n`);
}

// Fetch the requested chains' live catalogues, tolerating one side being down.
// Returns { premiere: [...] | null, scene: [...] | null } of { id, title }.
async function fetchCatalogues(chain) {
  const want = (c) => chain === c || chain === 'both';
  const [prem, scen] = await Promise.all([
    want('premiere')
      ? premiere.fetchCatalogue().catch((e) => { warn('Premiere catalogue', e); return null; })
      : Promise.resolve(null),
    want('scene')
      ? scene.fetchCatalogue().catch((e) => { warn('Scene catalogue', e); return null; })
      : Promise.resolve(null),
  ]);
  return { premiere: prem, scene: scen };
}

// Resolve the --movie text against each requested chain's catalogue. Each chain
// resolves independently because they use different identifiers (uuid vs slug)
// and may spell the title differently. Throws with the available titles when
// nothing matches anywhere, so the caller can just retry with --movies output.
async function resolveMovie(query, chain) {
  const cats = await fetchCatalogues(chain);
  const pick = (cat, label) => {
    if (!cat) return null;
    const { match, alternatives } = matchMovie(query, cat);
    if (!match) {
      note(`${label}: no movie matching "${query}" in its listings; skipping this chain`);
      return null;
    }
    if (alternatives.length) {
      note(`${label}: "${query}" also matches ${alternatives.map((a) => `"${a.title}"`).join(', ')} — using "${match.title}"`);
    }
    return match;
  };
  const prem = pick(cats.premiere, 'Premiere');
  const scen = pick(cats.scene, 'Scene');
  if (!prem && !scen) {
    const titles = [...new Set([...(cats.premiere || []), ...(cats.scene || [])].map((m) => m.title))].sort();
    const listing = titles.length ? `\nCurrently listed:\n  - ${titles.join('\n  - ')}` : '';
    throw new Error(`no movie matching "${query}" on the requested chain(s).${listing}`);
  }
  return { title: (prem || scen).title, premiere: prem, scene: scen };
}

async function listMovies(chain, asJson) {
  const cats = await fetchCatalogues(chain);
  if (asJson) {
    process.stdout.write(JSON.stringify({
      premiere: cats.premiere && cats.premiere.map((m) => m.title),
      scene: cats.scene && cats.scene.map((m) => m.title),
    }, null, 2) + '\n');
    return;
  }
  const block = (label, cat) => {
    if (!cat) return;
    process.stdout.write(`\n${label} — ${cat.length} movie(s)\n`);
    for (const m of [...cat].sort((a, b) => a.title.localeCompare(b.title))) {
      process.stdout.write(`   ${m.title}\n`);
    }
  };
  block('PREMIERE CINEMAS', cats.premiere);
  block('SCENE CINEMAS (District 5)', cats.scene);
  process.stdout.write('\n');
}

// Fetch and normalise the live seat map for one session, whichever chain it is
// on, plus the checkout deep link the user opens to finish the booking.
async function seatGridFor(session, lang) {
  if (session.chain === 'premiere') {
    const layout = await premiere.fetchSeatLayout(session);
    return { grid: normalizePremiere(layout), checkoutUrl: premiere.checkoutUrl(session, lang) };
  }
  const items = await scene.fetchSeatPlan(session);
  return { grid: normalizeScene(items), checkoutUrl: session.checkoutUrl };
}

// Rank IMAX > PREMIUM > Standard across BOTH chains, and within the best
// available format tier break ties by MOST free seats (then earliest sensible
// time). We only fetch seat maps one format tier at a time — descending only if
// no session in the current tier can seat the whole party together — so a fast
// answer costs a handful of requests, not one per showtime.
async function suggestSeated(sessions, party, lang) {
  const tiers = [...new Set(sessions.map((s) => rankFormat(s.format)))].sort((a, b) => b - a);
  let fallback = null; // best split-party option seen, used only if no tier fits

  for (const tier of tiers) {
    const group = sessions.filter((s) => rankFormat(s.format) === tier).sort(byPreference);
    const enriched = (await mapLimit(group, SEAT_CONCURRENCY, async (s) => {
      try {
        const { grid, checkoutUrl } = await seatGridFor(s, lang);
        const pick = pickBestSeats(grid, party);
        if (!pick) return null;
        return { session: s, pick, free: countFree(grid), checkoutUrl };
      } catch (e) {
        warn(`${s.chain} seats @ ${s.cinemaName} ${s.time}`, e);
        return null;
      }
    })).filter(Boolean);

    const together = enriched.filter((e) => e.pick.together);
    if (together.length) {
      together.sort((a, b) => b.free - a.free || byPreference(a.session, b.session));
      return { suggestion: together[0], exhausted: false };
    }
    if (!fallback && enriched.length) {
      enriched.sort((a, b) => b.free - a.free || byPreference(a.session, b.session));
      fallback = enriched[0];
    }
  }
  return { suggestion: fallback, exhausted: tiers.length > 0 };
}

function fmtSession(s) {
  const t12 = s.time12 ? ` (${s.time12})` : '';
  return `${s.time}${t12}  ${String(s.format).padEnd(9)}  ${s.cinemaName}${s.chain === 'scene' ? '' : ' / ' + s.screenName}`;
}

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.help) { process.stdout.write(HELP); return; }
  if (!['premiere', 'scene', 'both'].includes(opts.chain)) throw new Error('--chain must be premiere, scene, or both');
  if (opts.listMovies) { await listMovies(opts.chain, opts.json); return; }
  if (!Number.isInteger(opts.seats) || opts.seats < 1) throw new Error('--seats must be a positive integer');

  const isoDate = resolveDate(opts.date);
  const wd = weekdayName(isoDate);

  const resolved = await resolveMovie(opts.movie, opts.chain);
  let sessions = await gatherSessions(isoDate, resolved);
  sessions = sessions.filter((s) => matchCinema(s, opts.cinema) && matchTime(s, opts.time));

  const premiereSessions = sessions.filter((s) => s.chain === 'premiere');
  const sceneSessions = sessions.filter((s) => s.chain === 'scene');

  // Both chains expose live seat maps, so the suggestion is picked across all
  // matching sessions (best format tier, then most free seats).
  let result = { suggestion: null, exhausted: false };
  if (sessions.length) {
    result = await suggestSeated(sessions, opts.seats, opts.lang);
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify({
      movie: resolved.title, date: isoDate, weekday: wd, party: opts.seats,
      premiere: premiereSessions, scene: sceneSessions,
      suggestion: result.suggestion && {
        chain: result.suggestion.session.chain,
        cinema: result.suggestion.session.cinemaName,
        format: result.suggestion.session.format,
        time: result.suggestion.session.time,
        seats: result.suggestion.pick.seatNames,
        together: result.suggestion.pick.together,
        seatType: result.suggestion.pick.seatType,
        unitPrice: result.suggestion.pick.unitPrice,
        total: result.suggestion.pick.total,
        freeSeats: result.suggestion.free,
        checkoutUrl: result.suggestion.checkoutUrl,
      },
    }, null, 2) + '\n');
    return;
  }

  printReport(resolved.title, isoDate, wd, opts, premiereSessions, sceneSessions, result);
}

function printReport(title, isoDate, wd, opts, premiereSessions, sceneSessions, result) {
  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
  const out = process.stdout;
  out.write(`\n🎬 ${title} — ${cap(wd)} ${isoDate}  ·  party of ${opts.seats}\n`);
  if (opts.cinema) out.write(`   cinema filter: "${opts.cinema}"\n`);
  out.write('\n');

  if (opts.chain !== 'scene') {
    out.write(`PREMIERE CINEMAS — ${premiereSessions.length} showtime(s)  [live seat maps]\n`);
    for (const s of [...premiereSessions].sort(byPreference)) out.write(`   ${fmtSession(s)}\n`);
    if (!premiereSessions.length) out.write('   (none)\n');
    out.write('\n');
  }

  if (opts.chain !== 'premiere') {
    out.write(`SCENE CINEMAS (District 5) — ${sceneSessions.length} showtime(s)  [live seat maps]\n`);
    for (const s of [...sceneSessions].sort(byPreference)) {
      out.write(`   ${fmtSession(s)}${s.soldOut ? '  — SOLD OUT' : ''}\n`);
    }
    if (!sceneSessions.length) out.write('   (none)\n');
    out.write('\n');
  }

  const sug = result.suggestion;
  out.write('─'.repeat(64) + '\n');
  if (sug) {
    const s = sug.session;
    const p = sug.pick;
    const price = p.unitPrice != null
      ? `${p.seatType} · EGP ${p.unitPrice} each · total EGP ${p.total}`
      : `${p.seatType} · price shown at checkout`;
    out.write(`⭐ SUGGESTED: ${s.cinemaName} · ${s.format} · ${s.time}\n`);
    out.write(`   Best ${opts.seats} seat(s): ${p.seatNames.join(', ')}` +
      `${p.together ? '' : '  (⚠ not adjacent — no single row fit the party)'}\n`);
    out.write(`   ${price}   (${sug.free} seats free in this screen)\n\n`);
    out.write(`   👉 Open to choose/confirm seats & pay:\n   ${sug.checkoutUrl}\n`);
  } else {
    out.write('No bookable session matched your filters.\n');
  }
  out.write('─'.repeat(64) + '\n\n');
}

main().catch((e) => { process.stderr.write(`Error: ${e.message}\n`); process.exit(1); });
