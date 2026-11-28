// js/services/palette.js - Single source of truth for every user-pickable colour.
//
// The Morandi preset palette used to be duplicated verbatim in four files
// (tag manager, folder dialog, folder selector, API detail dialog) and the
// default colour was spelled out as a literal in eight more places. Every
// one of those is now an import from here.
//
// Colours that live in CSS as tokens (--color-text-primary and friends)
// are mirrored below as constants only where JS has to hand a colour back
// to CSS. The values must stay in sync with css/variables.css.

/**
 * The Morandi preset palette offered by every colour picker.
 * Order matters — it is the visual order of the swatch grid.
 */
export const PRESET_COLORS = [
  '#E8C5C5', '#BFD0DD', '#BFD4C5', '#CFC0D8', '#B8C5D6', '#E8C9B5',
  '#E5DAB8', '#CFC8C0', '#D6C0B8', '#B8D0CC', '#D4BEC5', '#C2D4B8',
];

/**
 * The colour a tag / folder / API gets when the user never picked one.
 */
export const DEFAULT_COLOR = '#E8C5C5';

/**
 * Colours for the default tag set created on first run.
 */
export const SEED_TAG_COLORS = {
  Roleplay: '#E8C5C5',
  Tutorial: '#BFD0DD',
  Daily: '#BFD4C5',
  Fantasy: '#CFC0D8',
  'Sci-Fi': '#B8C5D6',
  Romance: '#E8C9B5',
  Mystery: '#E5DAB8',
};

/**
 * Main text colour — same value as --color-text-primary in css/variables.css.
 */
export const TEXT_PRIMARY = '#4A4039';

/**
 * Inverse text colour (on dark / saturated fills) — same value as
 * --color-text-inverse in css/variables.css.
 */
export const TEXT_INVERSE = '#FFFFFF';

/**
 * Base cream that soft tints are mixed into — same value as
 * --color-bg-primary in css/variables.css. The soft fill of a chip is
 * 40% of the source colour mixed into this cream.
 */
const SOFT_BASE = { r: 253, g: 248, b: 240 };

/**
 * How much of the source colour survives in a soft tint (the rest is the
 * cream base). Mirrors --chip-mix-ratio in css/variables.css.
 */
const SOFT_MIX = 0.40;

/**
 * Luminance at or above which the dark text colour stays readable.
 */
const CONTRAST_LUMINANCE_THRESHOLD = 160;

/**
 * Normalize any colour value (hex / rgb() / rgba()) into the #RRGGBB form
 * that <input type="color"> requires. Falls back to the first preset.
 *
 * @param {string} value  the colour to normalize
 * @returns {string}  '#RRGGBB'
 */
export function rgbToHex(value) {
  if (!value) return PRESET_COLORS[0];
  const v = String(value).trim();
  if (v.startsWith('#')) {
    // Normalize 3-digit #abc -> #aabbcc and uppercase.
    if (v.length === 4) {
      return ('#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3]).toUpperCase();
    }
    return v.toUpperCase();
  }
  const m = v.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!m) return PRESET_COLORS[0];
  return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/**
 * Parse a colour into its RGB channels.
 * @param {string} input  '#rgb', '#rrggbb' or 'rgb(r, g, b)'
 * @returns {{r:number, g:number, b:number}|null}  null when unparseable
 */
export function parseColor(input) {
  if (!input) return null;
  const s = String(input).trim();

  // #rgb / #rrggbb
  if (s.startsWith('#')) {
    let hex = s.slice(1);
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
    if (hex.length !== 6) return null;
    if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }

  // rgb(r, g, b)
  const m = s.match(/rgba?\(([^)]+)\)/i);
  if (m) {
    const parts = m[1].split(',').map((p) => parseInt(p.trim(), 10));
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => !Number.isNaN(n))) {
      return { r: parts[0], g: parts[1], b: parts[2] };
    }
  }

  return null;
}

/**
 * Given a base colour, return the softened (Morandi) background: the raw
 * colour mixed into the warm cream base. CSS performs the same mix through
 * `color-mix(in srgb, var(--chip-color) 40%, var(--color-bg-primary))`,
 * so the two produce identical channels.
 *
 * @param {string} color  the source colour
 * @returns {string}  'rgb(r, g, b)' — the soft tint
 */
export function softColorFor(color) {
  const rgb = parseColor(color);
  if (!rgb) return '#F5EFE6';
  const r = Math.round(rgb.r * SOFT_MIX + SOFT_BASE.r * (1 - SOFT_MIX));
  const g = Math.round(rgb.g * SOFT_MIX + SOFT_BASE.g * (1 - SOFT_MIX));
  const b = Math.round(rgb.b * SOFT_MIX + SOFT_BASE.b * (1 - SOFT_MIX));
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Pick the readable text colour for a given fill, using the YIQ
 * luminance heuristic.
 *
 * @param {string} color  the source colour
 * @returns {string}  TEXT_PRIMARY or TEXT_INVERSE
 */
export function contrastTextFor(color) {
  const rgb = parseColor(color);
  if (!rgb) return TEXT_PRIMARY;
  const yiq = (rgb.r * 299 + rgb.g * 587 + rgb.b * 114) / 1000;
  return yiq >= CONTRAST_LUMINANCE_THRESHOLD ? TEXT_PRIMARY : TEXT_INVERSE;
}
