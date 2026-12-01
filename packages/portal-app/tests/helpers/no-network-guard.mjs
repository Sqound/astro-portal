// Preloaded into a child process (`node --import`): any attempt to open a
// connection to an address that is not the machine itself is written to the
// error output (`NETWORK-ATTEMPT <host>`) and refused. Local sockets and the
// loopback addresses stay open.
import net from "node:net";

const loopback = /^(?:localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/i;
const original = net.Socket.prototype.connect;

net.Socket.prototype.connect = function connect(...args) {
  const first = args[0];
  let host = "localhost";
  if (first && typeof first === "object" && !Array.isArray(first)) {
    if (first.path) return original.apply(this, args);
    host = first.host ?? "localhost";
  } else if (typeof first === "number" || /^\d+$/.test(String(first)))
    host = typeof args[1] === "string" ? args[1] : "localhost";
  else return original.apply(this, args);
  if (!loopback.test(String(host))) {
    process.stderr.write(`NETWORK-ATTEMPT ${host}\n`);
    const error = Object.assign(new Error(`no network: ${host}`), {
      code: "ENETUNREACH",
    });
    queueMicrotask(() => this.destroy(error));
    return this;
  }
  return original.apply(this, args);
};
