/// <reference lib="webworker" />

import { Nullable } from "@/libs/nullable/mod.ts";
import { Runner } from "@/mods/bobine/runner/mod.ts";
import { RpcErr, RpcError, RpcMethodNotFoundError, RpcOk, RpcRequestInit, RpcRequestPreinit } from "@hazae41/jsonrpc";

declare const self: DedicatedWorkerGlobalScope;

export class RpcWorkerServer {

  constructor(
    readonly runner: Runner
  ) { }

  async respond(request: RpcRequestInit) {
    try {
      self.postMessage(new RpcOk(request.id, await this.#route(request)).toJSON())
    } catch (cause: unknown) {
      self.postMessage(new RpcErr(request.id, RpcError.rewrap(cause)).toJSON())
    }
  }

  async #route(request: RpcRequestPreinit) {
    if (request.method === "ping") {
      const _ = request.params

      // NOOP 

      return "pong"
    }

    if (request.method === "bob_create") {
      const [code, salt] = request.params as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>]

      const digest = this.runner.create(code, salt)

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
    await server.respond(event.data)
  }, { passive: true })

  self.postMessage({ id: null, result: "pong" })
}

await main()