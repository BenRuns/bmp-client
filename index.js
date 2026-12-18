'use strict';

const DEFAULT_BROWSERMOB = Object.freeze({ host: 'localhost', port: 8080, protocol: 'http' });
const BODYLESS_METHODS = new Set(['GET', 'HEAD']);

class BrowserMobClient {
  constructor(config) {
    const { browserMob, ...rest } = config || {};
    Object.assign(this, rest);
    // Fresh object per client so instances never share (or mutate) defaults.
    this.browserMob = { ...DEFAULT_BROWSERMOB, ...browserMob };
    const bmp = this.browserMob;
    bmp.uri = `${bmp.protocol}://${bmp.host}:${bmp.port}`;
  }

  static createClient(config) {
    return new this(config);
  }

  createHar(options) {
    return this._callProxy('har', 'PUT', options);
  }

  getHar() {
    return this._callProxy('har', 'GET');
  }

  async closeProxies() {
    const { proxyList = [] } = (await this.listProxies()) || {};
    return Promise.all(proxyList.map(({ port }) => this.end(port)));
  }

  async setLimits(options) {
    await this._callProxy('limit', 'PUT', options);
    this.limits = { ...this.limits, ...options };
    return this.limits;
  }

  async start(options) {
    const proxyInfo = await this.callRest('proxy', 'POST', options);
    this.proxy = proxyInfo;
    return proxyInfo;
  }

  async end(port) {
    if (!port && !this.proxy) { return; }
    await this._callProxy(null, 'DELETE', null, port);
    if (!port || (this.proxy && this.proxy.port == port)) {
      delete this.proxy;
    }
  }

  listProxies() {
    return this.callRest('proxy', 'GET');
  }

  /**
   * Call browsermob-proxy's REST API directly.
   * Resolves to the parsed JSON response (or raw text / undefined when the
   * response is not JSON / empty). Rejects on non-2xx with an Error carrying
   * `statusCode` and `error` (the response body).
   */
  async callRest(url, method, data) {
    method = (method || 'GET').toUpperCase();
    const init = { method, headers: { accept: 'application/json' } };
    if (!BODYLESS_METHODS.has(method)) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(data || {});
    }

    const response = await fetch(`${this.browserMob.uri}/${url}`, init);
    const text = await response.text();
    const body = parseBody(text);

    if (!response.ok) {
      const err = new Error(`${response.status} - ${text}`);
      err.name = 'StatusCodeError';
      err.statusCode = response.status;
      err.error = body;
      throw err;
    }
    return body;
  }

  _callProxy(ext, method, data, proxyPort) {
    const url = `proxy/${proxyPort || this.proxy.port}/${ext || ''}`;
    return this.callRest(url, method, data);
  }
}

function parseBody(text) {
  if (!text) { return undefined; }
  try { return JSON.parse(text); } catch { return text; }
}

module.exports = BrowserMobClient;
