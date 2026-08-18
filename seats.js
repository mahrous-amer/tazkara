'use strict';

// Seat-map normalisation and "best seats" selection.
//
// Both chains are reduced to one common grid model so the picker is shared:
//   grid = { rows, nRows, nCols }
//   rows[r][c] = { row, col, name, free, seatType, price } | null   (null = aisle/gap)
//
// Rows are ordered front-to-back by grid index (row 0 nearest the screen). The
// "sweet spot" heuristic aims ~62% of the way back and horizontally centred, and
// keeps the whole party contiguous within a single row (a gap breaks
// contiguity). If no single row fits everyone, it falls back to the best-scoring
// individual seats and flags that the party is split.

const REAR_BIAS = 0.62; // 0 = front row, 1 = back row

// ---- normalisers -----------------------------------------------------------

// Premiere: `seatLayoutNew` is one block per price tier; each block has a
// `seatsFinal` rows x cols grid. A cell is a seat when it has `sl_seat_name`;
// free when `sl_seat_status === "0"`.
function normalizePremiere(seatLayout) {
  const rows = [];
  let nCols = 0;
  for (const block of seatLayout.seatLayoutNew || []) {
    (block.seatsFinal || []).forEach((rowCells, r) => {
      rows[r] = rows[r] || [];
      rowCells.forEach((cell, c) => {
        if (c + 1 > nCols) nCols = c + 1;
        if (cell && typeof cell === 'object' && cell.sl_seat_name) {
          rows[r][c] = {
            row: r,
            col: c,
            name: cell.sl_seat_name,
            free: String(cell.sl_seat_status) === '0',
            seatType: block.seatType,
            price: Number(block.seat_price),
          };
        } else if (rows[r][c] === undefined) {
          rows[r][c] = null;
        }
      });
    });
  }
  return { rows, nRows: rows.length, nCols };
}

// Scene: `/seat-plan` returns a flat list of grid cells. `app_id` is
// "grid-<row>-<col>" (1-based); `st` is the category (a seat-type name, or
// "Blank"/"SeatRowTitle" for non-seats); `st_name` is "Free" or "Occupied";
// `st_txt` is the seat label (e.g. "L15"). No per-seat price is exposed.
function normalizeScene(items) {
  const NON_SEAT = new Set(['Blank', 'SeatRowTitle']);
  const rows = [];
  let nRows = 0;
  let nCols = 0;
  for (const it of items || []) {
    const m = /^grid-(\d+)-(\d+)$/.exec(it.app_id || '');
    if (!m) continue;
    const r = parseInt(m[1], 10) - 1;
    const c = parseInt(m[2], 10) - 1;
    nRows = Math.max(nRows, r + 1);
    nCols = Math.max(nCols, c + 1);
    rows[r] = rows[r] || [];
    if (NON_SEAT.has(it.st)) {
      rows[r][c] = null;
    } else {
      rows[r][c] = {
        row: r,
        col: c,
        name: it.st_txt || null,
        free: it.st_name === 'Free',
        seatType: it.st,
        price: null,
      };
    }
  }
  return { rows, nRows, nCols };
}

// ---- picker ----------------------------------------------------------------

function scorePosition(rowIdx, colCentre, nRows, nCols) {
  const idealRow = REAR_BIAS * (nRows - 1);
  const idealCol = (nCols - 1) / 2;
  const rowDist = Math.abs(rowIdx - idealRow) / Math.max(1, nRows - 1);
  const colDist = Math.abs(colCentre - idealCol) / Math.max(1, nCols - 1);
  return rowDist * 1.2 + colDist; // weight row a touch above exact centring
}

function freeRuns(rowCells) {
  const runs = [];
  let run = [];
  for (const cell of rowCells || []) {
    if (cell && cell.free) run.push(cell);
    else { if (run.length) runs.push(run); run = []; }
  }
  if (run.length) runs.push(run);
  return runs;
}

// Pick `party` seats from a normalised grid.
function pickBestSeats(grid, party) {
  const { rows, nRows, nCols } = grid;

  // 1) Prefer `party` adjacent seats inside a single row.
  let best = null;
  rows.forEach((rowCells, r) => {
    for (const run of freeRuns(rowCells)) {
      for (let i = 0; i + party <= run.length; i++) {
        const window = run.slice(i, i + party);
        const colCentre = window.reduce((s, x) => s + x.col, 0) / party;
        const score = scorePosition(r, colCentre, nRows, nCols);
        if (!best || score < best.score) best = { seats: window, together: true, score };
      }
    }
  });
  if (best) return finalize(best);

  // 2) Fallback: best individual seats, party may be split across rows.
  const all = [];
  rows.forEach((rowCells, r) => {
    (rowCells || []).forEach((cell) => {
      if (cell && cell.free) all.push({ cell, score: scorePosition(r, cell.col, nRows, nCols) });
    });
  });
  all.sort((a, b) => a.score - b.score);
  const chosen = all.slice(0, party).map((x) => x.cell);
  if (chosen.length < party) return null; // not enough free seats at all
  return finalize({ seats: chosen, together: false, score: all[0].score });
}

function finalize(pick) {
  const seats = [...pick.seats].sort((a, b) => a.row - b.row || a.col - b.col);
  const first = seats[0] || {};
  const unit = first.price != null ? Number(first.price) : null;
  return {
    seats,
    seatNames: seats.map((s) => s.name).filter(Boolean),
    together: pick.together,
    score: pick.score,
    seatType: first.seatType || null,
    unitPrice: unit,
    total: unit != null ? unit * seats.length : null,
  };
}

function countFree(grid) {
  let n = 0;
  for (const rowCells of grid.rows) for (const cell of rowCells || []) if (cell && cell.free) n++;
  return n;
}

module.exports = { normalizePremiere, normalizeScene, pickBestSeats, countFree };
