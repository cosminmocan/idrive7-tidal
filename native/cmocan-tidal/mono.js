'use strict';
/**
 * mono.js - milliseconds for measuring how long something took or is to wait: they only ever go forward. The head
 * unit sets its clock while the service runs (from GPS or the phone, after a start without either), so a time made
 * with Date.now() can jump by hours: a wait would end at once, or never. Date.now() stays for what is a time of day:
 * the log's lines, a login's end and the session's expiry (docs/PROTOCOL.md).
 *
 * Node 8.9.4 (no process.hrtime.bigint, no global performance).
 */
module.exports = () => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; };
