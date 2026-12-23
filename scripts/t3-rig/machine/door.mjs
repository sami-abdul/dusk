// The one container of a rig that touches the host. The machines sit on closed networks with no way
// out, so this passes the published ports on to them and nothing else.
import net from 'node:net';

for (const { listen, host, port } of JSON.parse(process.env.RIG_DOOR)) {
  net.createServer((socket) => {
    const upstream = net.connect(port, host);
    socket.pipe(upstream).pipe(socket);
    const end = () => { socket.destroy(); upstream.destroy(); };
    socket.on('error', end).on('close', end);
    upstream.on('error', end).on('close', end);
  }).listen(listen, '0.0.0.0');
}
