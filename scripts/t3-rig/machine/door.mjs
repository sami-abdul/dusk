// The one container of a rig that touches the host. The machines sit on closed networks with no way
// out, so this passes the published ports on to them and nothing else.
import net from 'node:net';
import { used } from './idle.mjs';

for (const { listen, host, port } of JSON.parse(process.env.RIG_DOOR)) {
  net.createServer((socket) => {
    const upstream = net.connect(port, host);
    socket.pipe(upstream).pipe(socket);
    // What the host sends is somebody at work. What a page left open receives is not.
    socket.on('data', used);
    const end = () => { socket.destroy(); upstream.destroy(); };
    socket.on('error', end).on('close', end);
    // Not on its 'close': the pipe ends the socket then, after the last bytes have left.
    upstream.on('error', end);
  }).listen(listen, '0.0.0.0');
}
