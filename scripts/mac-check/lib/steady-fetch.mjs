/**
 * Lets `fetch` meet a program that goes away while it is asked.
 *
 * Node.js 24 before 24.23 sets an option on each new connection of `fetch`. macOS refuses that when the other
 * side has closed the connection by then, and the error comes outside every promise, so it ends the program.
 * The check asks all the time while Dusk and T3 restart, so it meets that moment. With this the request fails
 * by itself, as it does in later versions.
 */
import net from 'node:net';

const { setTypeOfService } = net.Socket.prototype;
if (setTypeOfService) {
  net.Socket.prototype.setTypeOfService = function (...args) {
    try {
      return setTypeOfService.apply(this, args);
    } catch {
      return this;
    }
  };
}
