/**
 * A second machine's T3, on the same Mac: a server of its own with its own home folder, reached over
 * https at a name in a tailnet or at an address like those of T3 Connect. T3 and Dusk cannot tell it from
 * another computer. The names and their certificate exist on this machine only.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { check } from './report.mjs';
import { installT3App, T3OnMac } from './t3-mac.mjs';
import { RIG, T3Server } from './t3-server.mjs';
import { sleep } from './terminal.mjs';

/** The names it is reached at, each with an address of its kind. This Mac answers on both addresses too. */
const PLACES = {
  tailscale: { host: 'studio.example-rig.ts.net', address: '100.97.1.12' },
  connect: { host: `prod-${'5d7a0c1e'.repeat(4)}.t3coderelay.com`, address: '29.213.1.12' },
};
const PORT = 3774;

export class SecondT3 extends T3Server {
  /** `route` is how the others reach it: `tailscale` or `connect`. */
  constructor({ home, temp, command, route = 'tailscale' }) {
    const folder = path.join(home, 'studio');
    super({ base: path.join(folder, '.t3'), code: path.join(folder, 'code'), temp, name: 'studio' });
    this.folder = folder;
    this.command = command;
    this.url = `https://${PLACES[route].host}`;
    this.tls = path.join(temp, 'studio-tls');
    /** The authority that signed its certificate. T3 and Dusk must know it. */
    this.authority = path.join(this.tls, 'ca.pem');
  }

  /** Gives this Mac those names and addresses, and a certificate for them that the whole Mac trusts. */
  prepare() {
    // `t3 environment link` connects by itself, so the command needs the authority as T3's app does.
    process.env.NODE_EXTRA_CA_CERTS = this.authority;
    fs.mkdirSync(this.folder, { recursive: true });
    if (fs.existsSync(path.join(this.tls, 'cert.pem'))) return;
    fs.mkdirSync(this.tls, { recursive: true });
    const openssl = (...args) => execFileSync('/usr/bin/openssl', args, { cwd: this.tls, stdio: 'pipe' });
    fs.writeFileSync(path.join(this.tls, 'ca.cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=ca\nprompt=no\n[dn]\nCN=Mac check authority\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n');
    fs.writeFileSync(path.join(this.tls, 'host.cnf'), `[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=Studio\n[ext]\nsubjectAltName=${Object.values(PLACES).map(({ host }) => `DNS:${host}`).join(',')}\nextendedKeyUsage=serverAuth\n`);
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-config', 'ca.cnf', '-keyout', 'ca-key.pem', '-out', 'ca.pem');
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-config', 'host.cnf', '-keyout', 'key.pem', '-out', 'host.csr');
    openssl('x509', '-req', '-in', 'host.csr', '-CA', 'ca.pem', '-CAkey', 'ca-key.pem', '-CAcreateserial', '-days', '30', '-sha256', '-extfile', 'host.cnf', '-extensions', 'ext', '-out', 'cert.pem');
    const root = (command) => spawnSync('sudo', ['/bin/sh', '-c', command], { encoding: 'utf8', timeout: 30_000 });
    for (const { host, address } of Object.values(PLACES)) root(`echo '${address} ${host}' >> /etc/hosts; ifconfig lo0 alias ${address} 255.255.255.255`);
    root('dscacheutil -flushcache; killall -HUP mDNSResponder');
    root('security authorizationdb write com.apple.trust-settings.admin allow');
    root(`security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain '${this.authority}'`);
  }

  /** Starts the server and the https address in front of it. Returns the seconds until it answers there. */
  async start({ seconds = 120 } = {}) {
    const from = Date.now();
    const env = { ...process.env, T3CODE_HOME: this.base, T3CODE_TELEMETRY_ENABLED: 'false', NODE_EXTRA_CA_CERTS: this.authority };
    const log = fs.openSync(path.join(this.temp, 'studio.log'), 'a');
    this.server = spawn(this.command, ['serve', '--host', '127.0.0.1', '--port', String(PORT), '--no-browser', '--base-dir', this.base, this.folder], {
      cwd: this.folder, env, stdio: ['ignore', log, log],
    });
    if (!this.front) this.#openFront(log);
    const answered = await this.answered(from, seconds);
    check(answered !== null, `The second T3 does not answer. The end of its log:\n${this.log()}`);
    const { status, stdout, stderr } = spawnSync('/usr/bin/curl', ['-sS', '--max-time', '10', '--cacert', this.authority, `${this.url}/.well-known/t3/environment`], { encoding: 'utf8' });
    check(status === 0 && stdout.includes('environmentId'), `${this.url} does not lead to it: ${stderr}${stdout}\nThe end of its log:\n${this.log()}`);
    return answered;
  }

  /** What stands in front of a machine of the rig, with this Mac's folders. */
  #openFront(log) {
    const machine = path.join(RIG, 'machine');
    const front = path.join(this.temp, 'studio-front.mjs');
    fs.writeFileSync(front, fs.readFileSync(path.join(machine, 'front.mjs'), 'utf8')
      .replaceAll('/rig-tls', this.tls).replaceAll('/rig-agent', this.scripts).replaceAll("'./", `'${pathToFileURL(machine).href}/`));
    this.front = spawn(process.execPath, [front], { env: { ...process.env, RIG_FRONT: JSON.stringify({ t3Port: PORT }) }, stdio: ['ignore', log, log] });
  }

  /** Ends every connection to it. It goes on running and takes new ones. */
  async hangUp() {
    const ended = new Promise((resolve) => this.front.once('exit', resolve));
    this.front.kill('SIGKILL');
    await ended;
    this.#openFront(fs.openSync(path.join(this.temp, 'studio.log'), 'a'));
  }

  /** The end of what it printed, without any code or token, also none drawn to be scanned. */
  log() {
    const lines = fs.readFileSync(path.join(this.temp, 'studio.log'), 'utf8').split('\n').filter((line) => line.trim() && !/[█▀▄]/.test(line));
    return lines.slice(-15).join('\n').replace(/((?:token|code|credential)\S*?[=: ]+)\S+/gi, '$1…');
  }

  async stop() {
    this.disconnect();
    const ended = new Promise((resolve) => this.server.once('exit', resolve));
    this.server.kill('SIGTERM');
    const quiet = await Promise.race([ended.then(() => true), sleep(20_000).then(() => false)]);
    if (!quiet) this.server.kill('SIGKILL');
  }

  /** Stops it for good, with what stands in front of it. */
  async end() {
    if (this.server && this.server.exitCode === null) await this.stop();
    this.front?.kill('SIGKILL');
  }
}

/** T3 for Mac and a second T3, both open for the first time and with names of their own. */
export async function openBothT3({ home, temp, out, route }) {
  const there = fs.readdirSync('/Applications').find((name) => /^T3 Code.*\.app$/.test(name));
  const app = there ? path.join('/Applications', there) : (await installT3App(temp)).app;
  const laptop = new T3OnMac({ app, home, temp });
  laptop.command = path.join(home, '.t3', 'bin', 't3');
  const studio = new SecondT3({ home, temp, command: laptop.command, route });
  // An earlier part on this machine may have used them.
  await laptop.stop();
  for (const one of [laptop, studio]) one.forget();
  try {
    studio.prepare();
    // T3's app and Dusk read this when they start. A real second machine has a certificate everyone knows.
    spawnSync('launchctl', ['setenv', 'NODE_EXTRA_CA_CERTS', studio.authority]);
    const first = await laptop.start();
    check(first !== null, "T3's server does not answer after two minutes.");
    for (let i = 0; i < 100 && !fs.existsSync(laptop.command); i++) await sleep(200);
    const second = await studio.start();
    await laptop.run(['environment', 'name', 'Laptop']);
    await studio.run(['environment', 'name', 'Studio']);
    studio.id = (await studio.identity()).environmentId;
    check(studio.id !== (await laptop.identity()).environmentId, 'Both are the same T3.');
    return { laptop, studio, words: `This Mac's T3 answered after ${first.toFixed(1)} s, the second one after ${second.toFixed(1)} s, at ${studio.url}.` };
  } catch (err) {
    // The caller has neither of them yet, so nobody else would close what is open.
    await closeBothT3({ laptop, studio, out });
    throw err;
  }
}

/** Links this Mac's T3 to the second one, as a person does with a code that T3 there shows. */
export async function linkT3(laptop, studio) {
  const { credential } = JSON.parse(await studio.run(['auth', 'pairing', 'create', '--ttl', '5m', '--label', 'Laptop', '--base-url', studio.url, '--json']));
  const hidden = (text) => text.replaceAll(credential, '…');
  const said = await laptop.run(['environment', 'link', studio.url, '--pairing-code', credential, '--access', 'full-access']).catch((err) => {
    throw new Error(hidden(err.message));
  });
  const links = JSON.parse(await laptop.run(['environment', 'list', '--json']));
  check(JSON.stringify(links).includes(studio.id), `T3 lists ${JSON.stringify(links)}`);
  return hidden(said);
}

/** Closes both and gives this Mac's programs their environment back. */
export async function closeBothT3({ laptop, studio, out }) {
  if (studio?.server) fs.writeFileSync(path.join(out, 'second-t3.log'), studio.log());
  await laptop?.stop();
  await studio?.end();
  spawnSync('launchctl', ['unsetenv', 'NODE_EXTRA_CA_CERTS']);
}
