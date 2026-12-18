'use strict';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const BrowserMob = require('../index');

// Minimal stand-in for browsermob-proxy's REST API.
function createFakeBrowserMob() {
  const state = { proxies: new Map(), nextPort: 8081, requests: [] };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      state.requests.push({ method: req.method, url: req.url, body: raw });
      const send = (status, payload) => {
        res.writeHead(status, payload === undefined ? {} : { 'content-type': 'application/json' });
        res.end(payload === undefined ? '' : JSON.stringify(payload));
      };

      const parts = req.url.split('/').filter(Boolean);
      if (parts[0] !== 'proxy') { return send(404, { error: 'not found' }); }

      if (parts.length === 1) {
        if (req.method === 'GET') {
          return send(200, { proxyList: [...state.proxies.keys()].map(port => ({ port })) });
        }
        if (req.method === 'POST') {
          const port = state.nextPort++;
          state.proxies.set(port, { har: null });
          return send(200, { port });
        }
      }

      const port = Number(parts[1]);
      const proxy = state.proxies.get(port);
      if (!proxy) { return send(404, { error: `No proxy on port ${port}` }); }

      if (parts.length === 2 && req.method === 'DELETE') {
        state.proxies.delete(port);
        return send(200);
      }
      if (parts[2] === 'har' && req.method === 'PUT') {
        proxy.har = { log: { version: '1.2', entries: [] } };
        return send(204);
      }
      if (parts[2] === 'har' && req.method === 'GET') { return send(200, proxy.har); }
      if (parts[2] === 'limit' && req.method === 'PUT') { return send(200); }
      if (parts[2] === 'hosts' && req.method === 'POST') { return send(200); }
      return send(405, { error: 'unsupported' });
    });
  });

  return { server, state };
}

describe('browsermob-proxy-client', () => {
  let fake;
  let config;

  before(async () => {
    fake = createFakeBrowserMob();
    await new Promise(resolve => fake.server.listen(0, '127.0.0.1', resolve));
    config = { browserMob: { host: '127.0.0.1', port: fake.server.address().port } };
  });

  after(() => new Promise(resolve => fake.server.close(resolve)));

  beforeEach(() => {
    fake.state.proxies.clear();
    fake.state.requests.length = 0;
  });

  describe('createClient', () => {
    it('instantiates a client with defaults', () => {
      const client = BrowserMob.createClient();
      assert.ok(client instanceof BrowserMob);
      assert.equal(client.browserMob.uri, 'http://localhost:8080');
    });

    it('fills in missing browserMob fields from defaults', () => {
      const client = BrowserMob.createClient({ browserMob: { host: 'bmp.local' } });
      assert.equal(client.browserMob.uri, 'http://bmp.local:8080');
    });

    it('does not share config between clients', () => {
      const a = BrowserMob.createClient({ browserMob: { port: 9090 } });
      const b = BrowserMob.createClient();
      assert.equal(a.browserMob.uri, 'http://localhost:9090');
      assert.equal(b.browserMob.uri, 'http://localhost:8080');
      assert.notEqual(a.browserMob, b.browserMob);
    });

    it('keeps other config keys on the instance', () => {
      const client = BrowserMob.createClient({ selenium: { port: 4444 } });
      assert.deepEqual(client.selenium, { port: 4444 });
    });
  });

  describe('start', () => {
    it('assigns the proxy port to the client', async () => {
      const client = BrowserMob.createClient(config);
      const info = await client.start();
      assert.equal(info.port, 8081);
      assert.deepEqual(client.proxy, info);
    });
  });

  describe('har', () => {
    it('creates and gets a har', async () => {
      const client = BrowserMob.createClient(config);
      await client.start();
      await client.createHar({ captureHeaders: true });
      const har = await client.getHar();
      assert.ok(har.log);

      const put = fake.state.requests.find(r => r.method === 'PUT');
      assert.equal(put.url, `/proxy/${client.proxy.port}/har`);
      assert.deepEqual(JSON.parse(put.body), { captureHeaders: true });
    });

    it('sends no body on GET', async () => {
      const client = BrowserMob.createClient(config);
      await client.start();
      await client.getHar();
      const get = fake.state.requests.find(r => r.method === 'GET');
      assert.equal(get.body, '');
    });
  });

  describe('setLimits', () => {
    it('merges limits onto the client', async () => {
      const client = BrowserMob.createClient(config);
      await client.start();
      await client.setLimits({ enable: true });
      await client.setLimits({ latency: 100 });
      assert.deepEqual(client.limits, { enable: true, latency: 100 });
    });
  });

  describe('callRest', () => {
    it("calls browsermob's REST API directly", async () => {
      const client = BrowserMob.createClient(config);
      await client.start();
      await client.callRest(`proxy/${client.proxy.port}/hosts`, 'POST', { 'example.com': '1.2.3.4' });
      const req = fake.state.requests.at(-1);
      assert.deepEqual(JSON.parse(req.body), { 'example.com': '1.2.3.4' });
    });

    it('rejects with statusCode on non-2xx', async () => {
      const client = BrowserMob.createClient(config);
      await assert.rejects(client.callRest('proxy/9999/har', 'GET'), err => {
        assert.equal(err.name, 'StatusCodeError');
        assert.equal(err.statusCode, 404);
        assert.deepEqual(err.error, { error: 'No proxy on port 9999' });
        return true;
      });
    });
  });

  describe('end', () => {
    it('shuts down the current proxy', async () => {
      const client = BrowserMob.createClient(config);
      await client.start();
      const port = client.proxy.port;
      await client.end();
      assert.equal(client.proxy, undefined);
      const { proxyList } = await client.listProxies();
      assert.ok(!proxyList.some(p => p.port === port));
    });

    it('is a no-op when nothing is running', async () => {
      const client = BrowserMob.createClient(config);
      await client.end();
      assert.equal(fake.state.requests.length, 0);
    });

    it('keeps the current proxy when ending a different port', async () => {
      const client = BrowserMob.createClient(config);
      const other = BrowserMob.createClient(config);
      await client.start();
      await other.start();
      await client.end(other.proxy.port);
      assert.ok(client.proxy);
    });
  });

  describe('listProxies / closeProxies', () => {
    it('lists and closes all proxies', async () => {
      const client = BrowserMob.createClient(config);
      await client.start();
      await BrowserMob.createClient(config).start();
      const before = await client.listProxies();
      assert.equal(before.proxyList.length, 2);

      await client.closeProxies();
      const after = await client.listProxies();
      assert.equal(after.proxyList.length, 0);
    });
  });
});
