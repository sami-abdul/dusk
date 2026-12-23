#!/usr/bin/env node
// Answers what T3 and Dusk ask the `tailscale` command, from the rig's own closed network. A
// machine whose Tailscale address is cut answers as one where Tailscale is turned off.
import os from 'node:os';

const { self, peers } = JSON.parse(process.env.RIG_TAILNET);
const up = Object.values(os.networkInterfaces()).flat().some((one) => one.address === self.ip);
const args = process.argv.slice(2);
const entry = (one, online) => ({
  ID: one.name, HostName: one.name, DNSName: `${one.dns}.`, OS: 'linux', TailscaleIPs: [one.ip], Online: online, Active: online,
});

if (args[0] === 'status' && args.includes('--json')) {
  console.log(JSON.stringify({
    Version: '1.90.0', BackendState: up ? 'Running' : 'Stopped', MagicDNSSuffix: self.dns.replace(/^[^.]+\./, ''),
    CertDomains: [self.dns], Self: entry(self, up), Peer: Object.fromEntries(peers.map((one) => [one.name, entry(one, up)])),
  }));
} else if (args[0] === 'serve' && args[1] === 'status') {
  console.log(JSON.stringify(up ? {
    TCP: { 443: { HTTPS: true } }, Web: { [`${self.dns}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3773' } } } },
  } : {}));
} else if (args[0] === 'version') {
  console.log('1.90.0');
} else if (args[0] === 'ip') {
  if (up) console.log(self.ip);
} else {
  console.error('The rig\'s tailscale command only reports its state.');
  process.exit(1);
}
