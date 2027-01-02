// Single source for the shipped version: sw.js uses it as CACHE and
// crashreport.js sends it as report `version`. Bump only this value.
// Plain global assignment (no exports) so the classic service worker can
// load it with importScripts() and ES modules can import it for effect.
globalThis.PALLET_POLKA_VERSION = '20270102-4';
