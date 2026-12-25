/** TCP forwarder for docker-compose.dev.yml. Usage: bun dev-forward.ts <listen> <host> <port> */
import { connect, createServer } from "node:net";

const [listen, host, port] = process.argv.slice(2);
createServer(client => {
    const upstream = connect(Number(port), host);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.pipe(upstream).pipe(client);
}).listen(Number(listen), "0.0.0.0");
