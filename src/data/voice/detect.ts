import * as ort from 'onnxruntime-web/wasm'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import modelUrl from './silero.onnx?url'

// Whether somebody speaks: Silero VAD (v6.1, MIT) in ONNX Runtime Web, both served by this site and
// only loaded for a voice call. It runs here, in the page, so that the voice goes quiet the moment the
// user talks over it, whatever the connection does.

let net: Promise<ort.InferenceSession> | null = null

/** Loads the model (once a page). */
export function loadDetector(): Promise<ort.InferenceSession> {
  net ??= (async () => {
    ort.env.wasm.numThreads = 1
    const [wasm, model] = await Promise.all([wasmUrl, modelUrl].map((u) => fetch(u).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('The voice detection could not be loaded'))))))
    ort.env.wasm.wasmBinary = wasm
    return ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'] })
  })()
  net.catch(() => (net = null))
  return net
}

/** One call's detector: it remembers the sound before. Answers how sure it is (0 to 1) that a frame of 512 samples is a voice. */
export function detector(session: ort.InferenceSession) {
  const rate = new ort.Tensor('int64', BigInt64Array.from([16000n]), [])
  let state = new ort.Tensor('float32', new Float32Array(256), [2, 1, 128])
  let before = new Float32Array(64)
  return async (frame: Int16Array): Promise<number> => {
    const x = new Float32Array(576)
    x.set(before)
    for (let i = 0; i < 512; i++) x[64 + i] = frame[i] / 32768
    before = x.slice(512)
    const out = await session.run({ input: new ort.Tensor('float32', x, [1, 576]), state, sr: rate })
    state = out.stateN as ort.Tensor as typeof state
    return (out.output.data as Float32Array)[0]
  }
}
