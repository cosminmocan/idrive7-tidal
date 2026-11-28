'use strict';
/**
 * http.js - the kinds of call the client makes through netx: a form POST to auth.tidal.com and a GET to
 * api.tidal.com with the client's headers (tidalapi request.py basic_request); F1: a POST (a form) or DELETE to
 * api.tidal.com the same way (a favourite added or taken out).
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

/** method GET, POST or DELETE; form (POST): sent as application/x-www-form-urlencoded */
function apiRequest(ctx, method, path, params, token, form) {
    const qs = querystring.stringify(params || {});
    const headers = { 'User-Agent': C.USER_AGENT, 'x-tidal-client-version': C.CLIENT_VERSION };
    if (token) headers.authorization = token.tokenType + ' ' + token.accessToken;
    const r = { method: method, url: ctx.baseUrls.api + path + (qs ? '?' + qs : ''), headers: headers, timeoutMs: C.TIMEOUT_MS };
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; r.body = querystring.stringify(form); }
    return ctx.netx.request(r).then((res) => { res.json = E.parseJson(res.body); return res; });
}
function apiGet(ctx, path, params, token) { return apiRequest(ctx, 'GET', path, params, token); }

module.exports = { postForm: postForm, apiGet: apiGet, apiRequest: apiRequest };
