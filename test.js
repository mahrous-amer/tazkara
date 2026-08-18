'use strict';

// Offline unit tests: node --test  (Node 18+; no dependencies).
// Network adapters are tested through their exported pure parsers with inline
// fixtures shaped like the real responses, so tests never touch the sites.

const test = require('node:test');
const assert = require('node:assert/strict');

const { matchMovie, normalizeTitle } = require('./movies');
const premiere = require('./premiere');
const scene = require('./scene');
const { resolveDate } = require('./dates');
const { pickBestSeats, normalizeScene, countFree } = require('./seats');

// ---- movies.js: title matching ---------------------------------------------

const CATALOGUE = [
  { id: '1001.51', title: 'The Odyssey' },
  { id: '8211.073', title: 'PAW Patrol: The Dino Movie (AR)' },
  { id: '9465.334', title: 'PAW Patrol: The Dino Movie (EN)' },
  { id: '2790.503', title: 'Dune: Part Three' },
];

test('matchMovie: exact title, case-insensitive', () => {
  const r = matchMovie('the odyssey', CATALOGUE);
  assert.equal(r.match.id, '1001.51');
});

test('matchMovie: partial title matches a single movie', () => {
  const r = matchMovie('odyssey', CATALOGUE);
  assert.equal(r.match.id, '1001.51');
  assert.deepEqual(r.alternatives, []);
});

test('matchMovie: word-order-insensitive token match', () => {
  const r = matchMovie('dune three', CATALOGUE);
  assert.equal(r.match.id, '2790.503');
});

test('matchMovie: ambiguous query surfaces alternatives', () => {
  const r = matchMovie('paw patrol', CATALOGUE);
  assert.ok(r.match, 'still picks a best candidate');
  assert.equal(r.alternatives.length, 1);
});

test('matchMovie: no match returns null', () => {
  const r = matchMovie('nonexistent film', CATALOGUE);
  assert.equal(r.match, null);
});

test('normalizeTitle strips punctuation and collapses spaces', () => {
  assert.equal(normalizeTitle('  Dune:  Part-Three! '), 'dune part three');
});

// ---- premiere.js: catalogue parser ------------------------------------------

// Miniature of the Next.js flight payload the homepage embeds: records open
// with movie_unique_identifier and carry movie_title later in the same object.
const PREMIERE_HTML = String.raw`self.__next_f.push([1,"x:[{\"movie_unique_identifier\":\"1001.51\",\"movie_id\":231,\"movie_plot\":\"After the Trojan War...\",\"movie_title\":\"The Odyssey\",\"ratings\":[]},{\"movie_unique_identifier\":\"2790.503\",\"movie_id\":9,\"movie_title\":\"Dune: Part Three\"},{\"movie_unique_identifier\":\"9106.135\",\"movie_title\":\"The Odyssey\"}]"])`;

test('premiere.parseCatalogue pairs uuid with title, deduped by title', () => {
  const movies = premiere.parseCatalogue(PREMIERE_HTML);
  assert.deepEqual(movies, [
    { id: '1001.51', title: 'The Odyssey' },
    { id: '2790.503', title: 'Dune: Part Three' },
  ]);
});

// ---- scene.js: catalogue parser ---------------------------------------------

const SCENE_HTML = `
  <a href="https://district5.scenecinemas.com/movie-details/the-odyssey.html" title="The Odyssey" class="universal_button">Book Now</a>
  <a href="https://district5.scenecinemas.com/movie-details/dune-part-three.html" title="Dune: Part Three">poster</a>
  <a href="https://district5.scenecinemas.com/movie-details/the-odyssey.html" title="The Odyssey">again</a>
`;

test('scene.parseCatalogue extracts slug/title pairs, deduped', () => {
  const movies = scene.parseCatalogue(SCENE_HTML);
  assert.deepEqual(movies, [
    { id: 'the-odyssey', title: 'The Odyssey' },
    { id: 'dune-part-three', title: 'Dune: Part Three' },
  ]);
});

// ---- dates.js ----------------------------------------------------------------

test('resolveDate: ISO passes through, DD-MM-YYYY flips', () => {
  assert.equal(resolveDate('2026-08-18'), '2026-08-18');
  assert.equal(resolveDate('18-08-2026'), '2026-08-18');
});

test('resolveDate: weekday resolves to next occurrence on or after today', () => {
  const today = new Date(2026, 7, 18); // Tuesday 2026-08-18
  assert.equal(resolveDate('tue', today), '2026-08-18');
  assert.equal(resolveDate('wednesday', today), '2026-08-19');
  assert.equal(resolveDate('monday', today), '2026-08-24');
});

// ---- seats.js ----------------------------------------------------------------

function sceneCell(r, c, free, label) {
  return { app_id: `grid-${r}-${c}`, st: 'Standard', st_name: free ? 'Free' : 'Occupied', st_txt: label };
}

test('pickBestSeats keeps the party contiguous in one row', () => {
  const grid = normalizeScene([
    sceneCell(1, 1, false, 'A1'), sceneCell(1, 2, true, 'A2'), sceneCell(1, 3, true, 'A3'),
    sceneCell(2, 1, true, 'B1'), sceneCell(2, 2, false, 'B2'), sceneCell(2, 3, true, 'B3'),
  ]);
  const pick = pickBestSeats(grid, 2);
  assert.equal(pick.together, true);
  assert.deepEqual(pick.seatNames, ['A2', 'A3']);
  assert.equal(countFree(grid), 4);
});
