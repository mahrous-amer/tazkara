# tazkara — Cairo cinema availability & checkout-link helper

*tazkara (تذكرة) = "ticket" in Egyptian Arabic.*

A zero-dependency Node.js CLI that checks showtimes for **any movie** on two
Cairo cinema chains (Premiere Cinemas and Scene Cinemas District 5), reports
availability for a given day, picks the best contiguous seats from the live
seat maps, suggests a cinema when you don't name one, and prints the
**ready-to-open checkout/payment link**.

It stops at the checkout link on purpose: no login, no seat reservation, no
payment is performed programmatically. You open the link and complete the
booking yourself.

## Usage

```bash
node tazkara.js --movies                     # what's playing on each chain
node tazkara.js                              # default movie, next Tuesday, 2 seats
node tazkara.js --movie "dune" --date fri --seats 4
node tazkara.js --movie "spider man" --chain scene --date today
node tazkara.js --movie "the odyssey" --date 2026-08-18 --cinema "Plaza"
node tazkara.js --movie "paw patrol" --date tomorrow --time 18 --json
```

| Option | Meaning | Default |
|---|---|---|
| `--movie <t>` | movie title, fuzzy-matched against each chain's live catalogue | `The Odyssey` |
| `--movies` | list the movies each chain currently shows, then exit | — |
| `--date <d>` | `tuesday` · `tomorrow` · `2026-08-18` · `18-08-2026` | `tuesday` |
| `--seats <n>` | party size | `2` |
| `--cinema <s>` | only cinemas whose name contains `<s>` | all |
| `--chain <c>` | `premiere` · `scene` · `both` | `both` |
| `--time <t>` | only sessions whose start matches (`18` or `18:15`) | all |
| `--lang <l>` | `en` · `ar` for Premiere checkout links | `en` |
| `--json` | structured JSON instead of the report | off |

Requires Node 18+ (uses built-in `fetch` and `crypto`), zero dependencies.
Install globally with `npm install -g tazkara` (then use `tazkara` in place of
`node tazkara.js`), or run once with `npx tazkara --movies`. From a clone, run
the offline test suite with `npm test`.

### Movie resolution

`--movie` takes a human title, not an internal ID. Each chain identifies
movies differently (Premiere: a catalogue UUID like `1001.51`; Scene: a URL
slug like `the-odyssey`), and the two sites often transliterate Arabic titles
differently (*"Saqr w Kanarya"* vs *"Sakr w Canaria"*). So the title is
resolved **per chain** against that chain's live catalogue: exact match beats
prefix, prefix beats substring, and as a last resort all query words must
appear in the title. If a chain doesn't list the movie it is skipped with a
warning; if neither chain matches, the error lists every title currently
showing so you can retry. Ambiguous matches (e.g. `--movie "paw patrol"` when
AR and EN cuts both exist) pick the best candidate and print the alternatives
on stderr.

## Using tazkara from a script or AI agent

`--json` prints one machine-readable object on stdout; warnings go to stderr;
a fatal error prints `Error: ...` and exits 1. See [AGENTS.md](AGENTS.md) for
a repo map and conventions. The JSON shape:

```jsonc
{
  "movie": "The Odyssey",          // resolved display title
  "date": "2026-08-18",
  "weekday": "tuesday",
  "party": 2,
  "premiere": [ /* sessions */ ],  // one per showtime; includes time, format, cinemaName
  "scene":    [ /* sessions */ ],
  "suggestion": {                  // null when nothing bookable matched
    "chain": "premiere",
    "cinema": "Premiere Plaza",
    "format": "IMAX",
    "time": "21:45",
    "seats": ["J11", "J12"],
    "together": true,              // false = party split across rows
    "seatType": "Standard",
    "unitPrice": 350,              // null when the chain hides prices pre-checkout
    "total": 700,
    "freeSeats": 89,
    "checkoutUrl": "https://..."   // open in a browser to pick seats & pay
  }
}
```

`node tazkara.js --movies --json` prints `{ "premiere": [titles], "scene": [titles] }`
(a chain is `null` when it wasn't requested via `--chain` or its catalogue
could not be fetched).

## How it works

The two sites are architecturally opposite, so each has its own adapter:

- **`premiere.js`** — Premiere is a Next.js SPA backed by a JSON API whose
  request and response bodies are **AES-256-CBC encrypted**. The key, IV, and a
  static bearer token are shipped in the site's own JavaScript bundle (the
  browser needs them to render the page, so they are effectively public). The
  adapter mirrors that encryption to read the same public showtime and seat-map
  data the website shows anonymous visitors — the "browse the listings" tier,
  nothing gated behind a user account. The movie catalogue itself is read from
  the server-rendered homepage payload, which embeds every current movie's
  title and catalogue UUID.
- **`scene.js`** — Scene (District 5) is server-rendered. Its homepage links
  every current movie as `/movie-details/<slug>.html`, which is how titles are
  resolved to slugs. Its date tabs hit a jQuery endpoint that returns an HTML
  fragment of showtimes. Its booking page (`/booking-<id>`) carries a per-visit
  `order_id` + CSRF token; echoing those back to `POST /seat-plan` returns the
  **live anonymous seat map** (free / occupied cells with labels). Scene does
  not expose a per-seat price anonymously, so the pick reports the seat type
  and defers the price to checkout.

Other modules:

- **`movies.js`** — the shared fuzzy title matcher (see *Movie resolution*).
- **`seats.js`** — reduces either chain's seat map to one common grid
  (`normalizePremiere` / `normalizeScene`) and picks the best seats: the party
  is kept **contiguous within one row**, scored toward the rear-centre "sweet
  spot" (~62 % back, horizontally centred). Falls back to the best individual
  seats (flagged as not-adjacent) if no single row fits the party. Screen
  orientation differs per chain, and the normalisers hide that from the picker.
- **`dates.js`** — resolves loose date tokens (`tue`, `tomorrow`, ISO,
  `DD-MM-YYYY`) to a canonical `YYYY-MM-DD`.
- **`config.js`** — per-site constants, the default movie, and the
  cinema-format ranking (IMAX > PREMIUM/VIP > Standard) used by the recommender.
- **`tazkara.js`** — the CLI: resolves the movie, gathers sessions, applies
  filters, runs the recommender (best format tier, then most free seats), and
  prints the report.
- **`test.js`** — offline unit tests (`node --test`); network adapters are
  tested through their exported pure parsers with inline fixtures.

## Notes & limitations

- **Cairo-specific.** The adapters target `premiere-cinemas.com` and
  `district5.scenecinemas.com`. Adding another chain means writing one adapter
  (catalogue + showtimes + optional seat map) that emits the common session
  shape, plus a `fetchCatalogue` entry in the CLI.
- **Encrypted ≠ private.** Premiere's client-side encryption only lightly
  obfuscates a public browsing API; the keys live in the shipped JS. If the
  site rotates them, update `config.js`.
- **Read-only by design.** The tool only reads the same public availability the
  sites show anonymous browsers and stops at the checkout link. It does not
  reserve seats, submit payment, or attempt to book occupied seats — those are
  server-authoritative and, for held/occupied seats, not possible regardless of
  the client.
- **Scraping is brittle.** Both adapters parse the sites' current HTML/payload
  shapes; a redesign will break them. The offline tests pin today's shapes so a
  breakage shows up as a parse returning nothing, not silent wrong answers.
- Showtimes, prices, and hall geometry are read **live** on each run; the
  helper caches nothing.
- Times use a "cinema day" that starts ~06:00, so a 01:15 show sorts as the
  night's last screening rather than the day's first.

## History

This started life as `odyssey-tickets`, a single-purpose helper for catching
*The Odyssey* (2026) on IMAX in Cairo — which is why that title is still the
default movie.

## License

[MIT](LICENSE)
