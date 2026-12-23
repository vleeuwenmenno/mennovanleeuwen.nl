// A stand-in ollama.com, for checks and local browser tests only: preload it
// (NODE_OPTIONS="--import ./scripts/ollama-fake-net.ts") with
//
//   OLLAMA_FAKE_CLOUD=http://127.0.0.1:<port>   what answers for https://ollama.com
//
// The server keeps believing it talks to the real address, so what it does only for Ollama Cloud
// (the plan's usage, server/agentOllamaUsage.ts) can be tested with no setting that could send a key
// elsewhere. Nothing in the server loads this file by itself.

const cloud = process.env.OLLAMA_FAKE_CLOUD
if (cloud) {
  const real = globalThis.fetch
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    return url.origin === 'https://ollama.com' ? real(`${cloud}${url.pathname}${url.search}`, init) : real(input, init)
  }
}
