'use strict';
/**
 * http.js - the kinds of call the client makes through netx: a form POST to auth.tidal.com and a GET to
 * api.tidal.com with the client's headers (tidalapi request.py basic_request); F1: a POST (a form) or DELETE to
 * api.tidal.com the same way (a favourite added or taken out). Contract 7: TIDAL's v2 API too, a PUT, headers of its
 * own on a write (If-None-Match).
 */
const querystring = require('querystring');
const C = require('./config');
const E = require('./errors');

function postForm(ctx, url, fields) {
    return ctx.netx.request({
        method: 'POST', url: url, body: querystring.stringify(fields), timeoutMs: C.TIMEOUT_MS,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': C.USER_AGENT },
    }).then((res) => { res.json = E.parseJson(res.body); return res; });
}

/** the v2 API's address: made from the v1 one (never a default of its own: a test's fake would be left for the real TIDAL) */
function v2Base(api) {
    if (!/\/v1\/$/.test(api)) throw E.tidalError('tidal-error', 'no v2 address for ' + api);
    return api.replace(/\/v1\/$/, '/v2/');
}

/** method GET, POST, PUT or DELETE; form (POST): sent as application/x-www-form-urlencoded; o: { v2, headers } */
function apiRequest(ctx, method, path, params, token, form, o) {
    const qs = querystring.stringify(params || {}), v2 = !!(o && o.v2);
    const headers = Object.assign({ 'User-Agent': C.USER_AGENT, 'x-tidal-client-version': C.CLIENT_VERSION }, o && o.headers);
    if (token) headers.authorization = token.tokenType + ' ' + token.accessToken;
    const r = { method: method, url: (v2 ? v2Base(ctx.baseUrls.api) : ctx.baseUrls.api) + path + (qs ? '?' + qs : ''), headers: headers, timeoutMs: C.TIMEOUT_MS };
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; r.body = querystring.stringify(form); }
    return ctx.netx.request(r).then((res) => { res.json = E.parseJson(res.body); return res; });
}
function apiGet(ctx, path, params, token) { return apiRequest(ctx, 'GET', path, params, token); }

module.exports = { postForm: postForm, apiGet: apiGet, apiRequest: apiRequest };
