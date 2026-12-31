'use strict';
/**
 * debugdest.js - where the debug log (debuglog.js) is sent: the project's address at Sentry (its "DSN",
 * https://<public key>@<host>/<project number>). It can only be written to, never read with, so it may be public.
 * null: there is none, the setting is not offered and nothing is ever recorded or sent.
 * Only the service as systemd starts it in the car takes it (the end of service.js); createService() alone, so every test, the
 * desktop run and the emulator, has none.
 */
const DSN = 'https://194d4cf8b4c9af448605d9656f6861d4@o4512696042651648.ingest.de.sentry.io/4512696061919312';

/** the address and the key of a DSN, or null: https only, the key alone (no secret part) */
function parse(dsn) {
    const m = /^https:\/\/([0-9a-f]{32})@([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\/(\d{1,20})$/.exec(String(dsn || ''));
    return m ? { url: 'https://' + m[2] + '/api/' + m[3] + '/envelope/', key: m[1] } : null;
}

module.exports = { DSN: DSN, parse: parse };
