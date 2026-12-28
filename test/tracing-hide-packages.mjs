// Resolve hooks that make the tracing packages unresolvable from the server's own build, as in an
// npm install of the server, while packages that depend on them keep resolving theirs.
const SERVER_BUILD = new URL("../build/", import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (/^@opentelemetry\/|^@sentry\/opentelemetry(\/|$)/.test(specifier) && context.parentURL?.startsWith(SERVER_BUILD)) {
    const error = new Error(`Cannot find package '${specifier}'`);
    error.code = "ERR_MODULE_NOT_FOUND";
    throw error;
  }
  return nextResolve(specifier, context);
}
