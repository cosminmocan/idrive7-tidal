'use strict';
/**
 * api.js - authenticated GETs to api.tidal.com/v1 and /v2 (tidalapi 0.9.0 request.py basic_request and
 * _refresh_access_token, session.py token_refresh):
 *
 * - the access token is refreshed when less than a minute is left (TOKEN_EXPIRY_MARGIN);
 * - a 401 causes one refresh and one retry; any number of requests that need a refresh at once share one;
 * - a refresh TIDAL refuses (400/401) deletes the session: 'login-expired'; not when the answer is about our request
 *   or the client (invalid_client, ...) or is not TIDAL's at all (no JSON): the login itself may be good;
 * - a request is for the account that was logged in when it was asked for (ctx.account): after a login's end, or another
 *   login, it is not sent, and not answered: 'not-logged-in' ('login-expired' while nobody is, TIDAL having refused the login);
 * - after a 429 (or TIDAL's abuse 403) nothing is sent until TIDAL's wait is over (tidalapi's backoff); it is logged.
 *
 *   get(path, params, { v2, background }) -> Promise<JSON>       v2: at api.tidal.com/v2 (contract 7: playlist folders, saved mixes)
 *   quiet() -> Promise          when nothing but background requests is on its way (background: the driver did not ask for it)
 *   answer(path, params, { v2 }) -> Promise<{ json, headers }>   a GET with the answer's headers (a playlist's ETag)
 *   write(method, path, form, { v2, params, headers }) -> Promise<JSON | null>   F1: a POST (form), PUT or DELETE with the same
 *                               rules; a 2xx answer need not be JSON (TIDAL's favourite writes answer with an empty body)
 */
const C = require('./config');
const E = require('./errors');
const H = require('./http');
const namesOf = require('./session').namesOf;

const EXPIRY_MARGIN_MS = 60 * 1000;
/** RFC 6749's token errors that say nothing about the saved login: it is kept, the request fails with tidal-error */
const NOT_THE_LOGIN = ['invalid_client', 'invalid_request', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope',
    'server_error', 'temporarily_unavailable'];

function createApi(ctx) {
    let refreshing = null;
    let backoffUntil = 0;
    let busy = 0, waiting = [];

    /** a new access token, once for every caller that sent staleToken */
    function refresh(staleToken) {
        if (refreshing) return refreshing;
        const s = ctx.session;
        if (!s) return Promise.reject(E.tidalError('login-expired', 'the session was removed'));
        if (s.accessToken !== staleToken) return Promise.resolve();
        refreshing = H.postForm(ctx, ctx.baseUrls.auth + 'token', {
            grant_type: 'refresh_token', refresh_token: s.refreshToken, client_id: C.CLIENT_ID, client_secret: C.CLIENT_SECRET,
        }).then((res) => {
            const j = res.json;
            if (res.status === 200 && j && typeof j.access_token === 'string' && j.access_token) {
                if (ctx.session !== s) throw E.tidalError('not-logged-in', 'logged out during the refresh');
                // TIDAL may rotate the refresh token; without a new one the old one stays valid
                ctx.setSession({
                    accessToken: j.access_token,
                    refreshToken: typeof j.refresh_token === 'string' && j.refresh_token ? j.refresh_token : s.refreshToken,
                    expiresAt: ctx.now() + Math.max(0, Number(j.expires_in) || 0) * 1000,
                    userId: s.userId, countryCode: s.countryCode, names: namesOf(j) || s.names,
                });
                return undefined;
            }
            if ((res.status === 400 || res.status === 401) && j && NOT_THE_LOGIN.indexOf(j.error) < 0) {
                if (ctx.session === s) ctx.dropSession(true);
                throw E.tidalError('login-expired', 'TIDAL refused the saved login: ' + res.status + ' ' + ((j && (j.error_description || j.error)) || ''), { status: res.status });
            }
            throw E.fromAnswer(res, 'the token refresh');
        }).then((v) => { refreshing = null; return v; }, (e) => { refreshing = null; throw e; });
        return refreshing;
    }

    function holdBack(err, what) {
        if (err.code === 'rate-limited') {
            backoffUntil = Math.max(backoffUntil, ctx.mono() + err.retryAfter * 1000);
            ctx.log(E.limitLine(err, what, 'nothing is asked for'));
        }
        return err;
    }

    /** o: { v2 (the v2 API), w (a write: { method, form, headers }) } -> { json, headers } */
    function send(path, params, retried, o) {
        const w = o.w;
        const s = ctx.session;
        if (!s || ctx.account !== o.account) return Promise.reject(ctx.gone(o.account));
        const token = { tokenType: s.tokenType || 'Bearer', accessToken: s.accessToken };
        const q = { countryCode: s.countryCode };
        Object.keys(params || {}).forEach((k) => { if (params[k] !== undefined && params[k] !== null) q[k] = params[k]; });
        return H.apiRequest(ctx, w ? w.method : 'GET', path, q, token, w ? w.form : null, { v2: o.v2, headers: w ? w.headers : undefined }).then((res) => {
            if (ctx.account !== o.account) throw ctx.gone(o.account);
            if (res.status >= 200 && res.status < 300) {
                if (!w && res.json === null) throw E.tidalError('tidal-error', 'not JSON from ' + path, { status: res.status });
                return { json: res.json, headers: res.headers || {} };
            }
            if (res.status === 401 && !retried && !E.isAssetRefusal(res.status, res.json)) {
                return refresh(token.accessToken).then(() => send(path, params, true, o));
            }
            throw holdBack(E.fromAnswer(res, path), (w ? w.method : 'GET') + ' ' + path);
        });
    }

    const json = (r) => r.json;
    function answer(path, params, o) { return call(path, params, { v2: !!(o && o.v2), background: !!(o && o.background) }); }
    function get(path, params, o) { return answer(path, params, o).then(json); }
    function write(method, path, form, o) {
        const x = o || {};
        return call(path, x.params || {}, { v2: !!x.v2, w: { method: method, form: form || null, headers: x.headers } }).then(json);
    }
    function call(path, params, o) {
        const s = ctx.session;
        if (!s) return Promise.reject(E.tidalError('not-logged-in', 'not logged in'));
        o.account = ctx.account;
        const wait = backoffUntil - ctx.mono();
        if (wait > 0) return Promise.reject(E.tidalError('rate-limited', 'waiting as TIDAL asked', { retryAfter: Math.ceil(wait / 1000) }));
        let first = Promise.resolve();
        if (s.expiresAt - ctx.now() <= EXPIRY_MARGIN_MS) {
            first = refresh(s.accessToken).catch((e) => {
                if (e.code === 'login-expired' || e.code === 'not-logged-in') throw e;
                ctx.log('tidal: early refresh failed, trying the old token: ' + e.message);
            });
        }
        const asked = first.then(() => send(path, params, false, o));
        if (o.background) return asked;
        busy += 1;
        return asked.then((v) => { done(); return v; }, (e) => { done(); throw e; });
    }
    function done() {
        busy -= 1;
        if (!busy) { const w = waiting; waiting = []; w.forEach((f) => f()); }
    }
    function quiet() { return busy ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve(); }

    return { get: get, answer: answer, write: write, quiet: quiet };
}

module.exports = { createApi: createApi };
