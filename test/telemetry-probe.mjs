import Module, { createRequire, register, syncBuiltinESMExports } from "node:module";
import { Server } from "node:http";

const mode = process.argv[2];
let providers = 0;
const originalLoad = Module._load;
Module._load = function (name, ...args) {
  const loaded = originalLoad.call(this, name, ...args);
  if (name === "@opentelemetry/sdk-trace-node") {
    return { ...loaded, NodeTracerProvider: class extends loaded.NodeTracerProvider {
      constructor(...args) { super(...args); providers++; }
    } };
  }
  return loaded;
};

if (mode === "stdio") {
  register("./telemetry-module-loader.mjs", import.meta.url);
  await import("../build/index.js");
  const cache = Object.keys(createRequire(import.meta.url).cache);
  console.log(JSON.stringify({ sdkModules: cache.filter((name) => name.includes("/@opentelemetry/sdk-")) }));
} else {
  // Exercise the HTTP entry without a socket; listening is checked separately.
  Server.prototype.listen = function (...args) { args.at(-1)(); return this; };
  syncBuiltinESMExports();
  const { trace } = await import("@opentelemetry/api");
  await import("../build/http.js");
  const { createHttpApp } = await import("../build/http-app.js");
  const app = createHttpApp({ baseUrl: "http://localhost", jwtSecret: "test-secret", apiBaseUrl: "http://localhost", write: () => {} });
  await app.close();
  console.log(JSON.stringify({ providers, providerRegistered: trace.getTracerProvider().getDelegate?.().constructor.name !== "NoopTracerProvider" }));
}
