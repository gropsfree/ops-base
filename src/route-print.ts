/** Print the route exported by one supernode body as JSON. Runs in its own process, so the body never loads into ops. */

import { pathToFileURL } from "node:url";

const file = process.argv[2];
if (file === undefined) {
  console.error("route-print needs the body file");
  process.exit(1);
}
const loaded: { route?: unknown } = await import(pathToFileURL(file).href);
if (loaded.route === undefined) {
  console.error("the supernode body must export route");
  process.exit(1);
}
process.stdout.write(JSON.stringify(loaded.route));
