/**
 * A second machine's T3, on the same Mac: a server of its own with its own home folder, reached over
 * https under a name of its tailnet. T3 and Dusk cannot tell it from another computer. The name and
 * its certificate exist on this machine only.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { check } from './report.mjs';
import { RIG, T3Server } from './t3-server.mjs';
import { sleep } from './terminal.mjs';

const HOST = 'studio.example-rig.ts.net';
/** An address as Tailscale gives them. This Mac answers on it too. */
const ADDRESS = '100.97.1.12';
const PORT = 3774;
export const STUDIO = `https://${HOST}`;

export class SecondT3 extends T3Server {
  constructor({ home, temp, command }) {
    const folder = path.join(home, 'studio');
    super({ base: path.join(folder, '.t3'), code: path.join(folder, 'code'), temp, name: 'studio' });
    this.folder = folder;
    this.command = command;
    this.tls = path.join(temp, 'studio-tls');
    /** The authority that signed its certificate. T3 and Dusk must know it. */
    this.authority = path.join(this.tls, 'ca.pem');
  }

  /** Gives this Mac the second name and address, and a certificate for it that the whole Mac trusts. */
  prepare() {
    // `t3 environment link` connects by itself, so the command needs the authority as T3's app does.
    process.env.NODE_EXTRA_CA_CERTS = this.authority;
    if (fs.existsSync(path.join(this.tls, 'cert.pem'))) return;
    fs.mkdirSync(this.tls, { recursive: true });
    fs.mkdirSync(this.folder, { recursive: true });
    const openssl = (...args) => execFileSync('/usr/bin/openssl', args, { cwd: this.tls, stdio: 'pipe' });
    fs.writeFileSync(path.join(this.tls, 'ca.cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=ca\nprompt=no\n[dn]\nCN=Mac check authority\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n');
    fs.writeFileSync(path.join(this.tls, 'host.cnf'), `[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=${HOST}\n[ext]\nsubjectAltName=DNS:${HOST}\nextendedKeyUsage=serverAuth\n`);
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-config', 'ca.cnf', '-keyout', 'ca-key.pem', '-out', 'ca.pem');
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-config', 'host.cnf', '-keyout', 'key.pem', '-out', 'host.csr');
    openssl('x509', '-req', '-in', 'host.csr', '-CA', 'ca.pem', '-CAkey', 'ca-key.pem', '-CAcreateserial', '-days', '30', '-sha256', '-extfile', 'host.cnf', '-extensions', 'ext', '-out', 'cert.pem');
    const root = (command) => spawnSync('sudo', ['/bin/sh', '-c', command], { encoding: 'utf8', timeout: 30_000 });
    root(`echo '${ADDRESS} ${HOST}' >> /etc/hosts; ifconfig lo0 alias ${ADDRESS} 255.255.255.255; dscacheutil -flushcache; killall -HUP mDNSResponder`);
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
    if (!this.front) {
      // What stands in front of a machine of the rig, with this Mac's folders.
      const machine = path.join(RIG, 'machine');
      const front = path.join(this.temp, 'studio-front.mjs');
      fs.writeFileSync(front, fs.readFileSync(path.join(machine, 'front.mjs'), 'utf8')
        .replaceAll('/rig-tls', this.tls).replaceAll('/rig-agent', this.scripts).replaceAll("'./", `'${pathToFileURL(machine).href}/`));
      this.front = spawn(process.execPath, [front], { env: { ...process.env, RIG_FRONT: JSON.stringify({ t3Port: PORT }) }, stdio: ['ignore', log, log] });
    }
    const answered = await this.answered(from, seconds);
    check(answered !== null, `The second T3 does not answer. The end of its log:\n${this.log()}`);
    const { status, stdout, stderr } = spawnSync('/usr/bin/curl', ['-sS', '--max-time', '10', '--cacert', this.authority, `${STUDIO}/.well-known/t3/environment`], { encoding: 'utf8' });
    check(status === 0 && stdout.includes('environmentId'), `${STUDIO} does not lead to it: ${stderr}${stdout}\nThe end of its log:\n${this.log()}`);
    return answered;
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

  end() {
    this.server?.kill('SIGTERM');
    this.front?.kill('SIGTERM');
  }
}
