import { RpcRequest, RpcRequestPreinit, RpcResponse, RpcResponseInit } from "@hazae41/jsonrpc";
import { Packed } from "@hazae41/webpack";

export class RpcHelperClient {

  constructor(
    readonly worker: Worker
  ) { }

  static async spawn(path: string) {
    const url = new URL(import.meta.resolve("./bin.js"))

    url.searchParams.set("path", path)

    const worker = new Worker(url, { type: "module" })

    const client = new RpcHelperClient(worker)

    await client.request({ id: null, method: "ping" })

    return client
  }

  requestSync<T>(init: RpcRequestPreinit) {
    const { method, params } = init

    using stack = new DisposableStack()

    const aborter = new AbortController()
    stack.defer(() => aborter.abort())

    const result = new Int32Array(new SharedArrayBuffer(4, { maxByteLength: 4 + (1024 * 1024) }))

    this.worker.postMessage({ method, params, result })

    if (Atomics.wait(result, 0, 0) !== "ok")
      throw new Error("Failed to wait")
    if (result[0] !== 1)
      throw new Error("Internal error")

    return Packed.decode(new Uint8Array(result.buffer, 4)) as T
  }

  async request<T>(init: RpcRequestPreinit) {
    const { id = crypto.randomUUID(), method, params } = init

    using stack = new DisposableStack()

    const future = Promise.withResolvers<T>()

    const aborter = new AbortController()
    stack.defer(() => aborter.abort())

    const request = new RpcRequest(id, method, params)

    this.worker.addEventListener("message", (event: MessageEvent<RpcResponseInit<T>>) => {
      const response = RpcResponse.from(event.data)

      if (response.id !== request.id)
        return

      response.inspectSync(future.resolve).inspectErrSync(future.reject)
    }, { signal: aborter.signal })

    this.worker.addEventListener("error", (event: ErrorEvent) => {
      future.reject(event.error)
    }, { signal: aborter.signal })

    this.worker.addEventListener("messageerror", (event: MessageEvent) => {
      future.reject(event.data)
    }, { signal: aborter.signal })

    this.worker.postMessage(request)

    return await future.promise
  }

}