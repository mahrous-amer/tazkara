'use strict';

// Shared movie-title matching.
//
// Each chain identifies a movie differently (Premiere: catalogue uuid, Scene:
// URL slug), so the CLI resolves the user's --movie text against each chain's
// live catalogue independently. Catalogues arrive here as [{ id, title }].

// Lowercase, strip everything but letters/digits, collapse runs of separators
// into single spaces: "Dune: Part-Three!" -> "dune part three".
function normalizeTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Score how well `query` matches `title` (both normalized). Higher wins:
//   4 exact · 3 prefix · 2 substring · 1 all query words appear in the title.
function scoreMatch(query, title) {
  if (title === query) return 4;
  if (title.startsWith(query)) return 3;
  if (title.includes(query)) return 2;
  const words = title.split(' ');
  if (query.split(' ').every((q) => words.includes(q))) return 1;
  return 0;
}

// Pick the best catalogue entry for `query`.
// Returns { match, alternatives }: `match` is the winning entry (null if
// nothing scored), `alternatives` are other entries that tied the top score —
// non-empty means the query was ambiguous (e.g. "paw patrol" with AR + EN cuts).
function matchMovie(query, movies) {
  const q = normalizeTitle(query);
  if (!q) return { match: null, alternatives: [] };
  const scored = movies
    .map((m) => ({ movie: m, score: scoreMatch(q, normalizeTitle(m.title)) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return { match: null, alternatives: [] };
  const top = scored.filter((x) => x.score === scored[0].score);
  return { match: top[0].movie, alternatives: top.slice(1).map((x) => x.movie) };
}

module.exports = { matchMovie, normalizeTitle };
