export async function resolve(specifier, context, nextResolve) {
  const result = await nextResolve(specifier, context);
  if (result.url.includes("/@opentelemetry/sdk-")) process.stderr.write("telemetry-sdk-loaded\n");
  return result;
}
