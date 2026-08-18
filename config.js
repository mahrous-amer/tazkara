'use strict';

// Static configuration extracted from the two cinema sites' own front-end code.
//
// Premiere ships an AES-256-CBC key/IV plus a static JWT inside its client JS
// bundle so the browser can decrypt API responses. Because the browser needs
// them, they are, by definition, public. We reuse them read-only to fetch the
// same showtime/seat data the site itself renders. Nothing here bypasses
// authentication or payment — it is the anonymous "browse the listings" tier.

// Movie used when no --movie flag is given. Any title playing on either chain
// works; identifiers are resolved against the sites' live catalogues at runtime.
const DEFAULT_MOVIE = 'The Odyssey';

const PREMIERE = {
  apiBase: 'https://mifcentral-api.premiere-cinemas.com',
  siteBase: 'https://www.premiere-cinemas.com',
  langId: 1, // 1 = English, 3 = Arabic
  countryId: '64',
  // AES-256-CBC material lifted from chunk 6575-*.js (function `S`/`GO`).
  aesKeyHex: 'e27202c6bea33dfc037280323f14f6bba8abc3af76410e6a56f9648c64aad070',
  aesIvHex: '7d020540333b085180529e5a721f44af',
  // Static bearer token embedded in the axios factory (module 2297).
  jwt:
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ0b2tlbiI6IjY0MjNlNDZhLTg4OWItNDhkYy05ODMxLTNiOGJjNTFlMmUzMiIsImlhdCI6MTc1MTYxMTA5M30.XKqXf4vky_da56nkgfzQ1oLIwJmkNw-4KlPl-CojKL4',
};

const SCENE = {
  siteBase: 'https://district5.scenecinemas.com',
};

// Cinema-format ranking used by the recommender: higher wins.
// Keys are matched case-insensitively as substrings of the reported format.
const FORMAT_RANK = [
  { match: 'imax', rank: 3, label: 'IMAX' },
  { match: 'premium', rank: 2, label: 'PREMIUM' },
  { match: 'premiere', rank: 2, label: 'PREMIERE' },
  { match: 'vip', rank: 2, label: 'VIP' },
  { match: 'deluxe', rank: 1, label: 'Deluxe' },
  { match: 'standard', rank: 1, label: 'Standard' },
];

function rankFormat(format) {
  const f = String(format || '').toLowerCase();
  for (const { match, rank } of FORMAT_RANK) {
    if (f.includes(match)) return rank;
  }
  return 0;
}

module.exports = { DEFAULT_MOVIE, PREMIERE, SCENE, rankFormat };
