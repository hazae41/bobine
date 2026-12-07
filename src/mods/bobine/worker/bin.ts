/// <reference lib="webworker" />

import { debug } from "@/libs/debug/mod.ts";
import { Nullable } from "@/libs/nullable/mod.ts";
import { Runner } from "@/mods/bobine/runner/mod.ts";
import { RpcErr, RpcError, RpcMethodNotFoundError, RpcOk, RpcRequestInit, RpcRequestPreinit } from "@hazae41/jsonrpc";
import { Packed } from "@hazae41/webpack";

declare const self: DedicatedWorkerGlobalScope;

export class RpcWorkerServer {

  constructor(
    readonly runner: Runner
  ) { }

  static async setup(path: string) {
    return new RpcWorkerServer(await Runner.setup(path))
  }

  async respond(request: RpcRequestInit) {
    try {
      const result = await this.#route(request)

      // debug(result)

      self.postMessage(new RpcOk(request.id, result).toJSON())

      return
    } catch (cause: unknown) {
      debug(cause)

      const error = RpcError.rewrap(cause)

      self.postMessage(new RpcErr(request.id, error).toJSON())

      return
    }
  }

  async respondSync(request: RpcRequestPreinit & { result: Int32Array<SharedArrayBuffer> }) {
    try {
      const result = await this.#route(request)

      // debug(result)

      const packed = Packed.encode(result)

      request.result.buffer.grow(4 + packed.length)

      new Uint8Array(request.result.buffer).set(packed, 4)

      Atomics.store(request.result, 0, 1)

      Atomics.notify(request.result, 0)

      return
    } catch (cause: unknown) {
      debug(cause)

      Atomics.store(request.result, 0, 2)

      Atomics.notify(request.result, 0)

      return
    }
  }

  async #route(request: RpcRequestPreinit) {
    if (request.method === "ping") {
      const _ = request.params

      // NOOP 

      return "pong"
    }

    if (request.method === "bob_uuid") {
      const _ = request.params

      // NOOP

      return this.runner.uuid
    }

    if (request.method === "bob_create") {
      const [code, salt] = request.params as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>]

      const digest = this.runner.createSync(code, salt)

      return digest
    }

    if (request.method === "bob_execute") {
      const [module, method, params, target] = request.params as [string, string, unknown[], Nullable<bigint>]

      const result = await this.runner.execute(module, method, params, target)

      return result
    }

    if (request.method === "bob_simulate") {
      const [module, method, params, target] = request.params as [string, string, unknown[], Nullable<bigint>]

      const result = await this.runner.simulate(module, method, params, target)

      return result
    }

    throw new RpcMethodNotFoundError()
  }

}

async function main() {
  const url = new URL(location.href)

  const path = url.searchParams.get("path")

  if (path == null)
    throw new Error()

  const runner = await Runner.setup(path)

  const server = new RpcWorkerServer(runner)

  self.addEventListener("message", async (event) => {
    if ("result" in event.data)
      return await server.respondSync(event.data)
    else
      return await server.respond(event.data)
  }, { passive: true })

  self.postMessage({ id: null, result: "pong" })
}

await main()