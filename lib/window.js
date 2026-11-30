'use strict';
// The most runs a window lists (schema.json's window maximum): chain.js asks
// listRuns for at most this many, and the cache keeps at least this many runs.
// (300: ch-access-github's listRuns lists it in up to three pages of 100)
const MAX_WINDOW = 300;
// The window a call gives none (schema.json's window default): one listing.
const DEFAULT_WINDOW = 100;

module.exports = {MAX_WINDOW, DEFAULT_WINDOW};
