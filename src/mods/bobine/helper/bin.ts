/// <reference lib="webworker" />

import { debug } from "@/libs/debug/mod.ts";
import { runAsImmediate } from "@/libs/sql/mod.ts";
import { Config } from "@/mods/bobine/config/mod.ts";
import { RpcErr, RpcError, RpcMethodNotFoundError, RpcOk, RpcRequestInit, RpcRequestPreinit } from "@hazae41/jsonrpc";
import { Packed } from "@hazae41/webpack";
import { connect, Database } from "@tursodatabase/database";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

declare const self: DedicatedWorkerGlobalScope

export class RpcHelperServer {

  constructor(
    readonly uuid: string,
    readonly path: string,
    readonly data: Database
  ) { }

  static async setup(path: string) {
    mkdirSync(join(path), { recursive: true })
    mkdirSync(join(path, "scripts"), { recursive: true })

    using config = Config.read<{ uuid: string }>(path)

    if (config.data.uuid == null)
      config.data.uuid = crypto.randomUUID()

    const { uuid } = config.data

    const data = await connect(join(path, "records.db"))

    await data.exec(`CREATE TABLE IF NOT EXISTS events (
      nonce INTEGER PRIMARY KEY AUTOINCREMENT,

      moment INTEGER NOT NULL,

      module TEXT NOT NULL,
      
      key BLOB NOT NULL,

      value BLOB NOT NULL
    );`)

    await data.exec(`CREATE TABLE IF NOT EXISTS moments (
      nonce INTEGER PRIMARY KEY AUTOINCREMENT,
      
      epoch INTEGER NOT NULL,

      module TEXT NOT NULL,

      method TEXT NOT NULL,
      
      params BLOB NOT NULL
    );`)

    return new RpcHelperServer(uuid, path, data)
  }

  async respond(request: RpcRequestInit) {
    try {
      const result = await this.#route(request)

      // debug(result)

      self.postMessage(new RpcOk(request.id, result).toJSON())

      return
    } catch (cause: unknown) {
      const error = RpcError.rewrap(cause)

      debug(cause)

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

      return this.uuid
    }

    if (request.method === "bob_create") {
      const [code, salt] = request.params as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>]

      const pack = Packed.encode([code, salt])

      const digestOfCodeAsRaw = new Uint8Array(await crypto.subtle.digest("SHA-256", code))
      const digestOfPackAsRaw = new Uint8Array(await crypto.subtle.digest("SHA-256", pack))

      const digestOfCodeAsHex = digestOfCodeAsRaw.toHex()
      const digestOfPackAsHex = digestOfPackAsRaw.toHex()

      if (!existsSync(join(this.path, "scripts", `${digestOfCodeAsHex}.wasm`)))
        writeFileSync(join(this.path, "scripts", `${digestOfCodeAsHex}.wasm`), code)

      if (!existsSync(join(this.path, "scripts", `${digestOfPackAsHex}.wasm`)))
        symlinkSync(`./${digestOfCodeAsHex}.wasm`, join(this.path, "scripts", `${digestOfPackAsHex}.wasm`), "file")

      return digestOfPackAsHex
    }

    if (request.method === "storage_get") {
      const [module, key] = request.params as [string, Uint8Array<ArrayBuffer>]

      const row = await this.data.get(`SELECT value FROM events event WHERE event.module = ? AND event.key = ? ORDER BY event.nonce DESC LIMIT 1;`, module, key)

      if (row == null)
        return null

      return new Uint8Array(row.value)
    }

    if (request.method === "storage_set") {
      const [module, method, params, writes] = request.params as [string, string, unknown[], [string, Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>][]]

      await runAsImmediate(this.data, async (data) => {
        const moment = await data.run(`INSERT INTO moments (epoch, module, method, params) VALUES (0, ?, ?, ?);`, module, method, Packed.encode(params))

        const writer = await data.prepare(`INSERT INTO events (moment, module, key, value) VALUES (?, ?, ?, ?);`)

        for (const [module, key, value] of writes)
          await writer.run(moment.lastInsertRowid, module, key, value)

        return
      })

      return
    }

    if (request.method === "sha256_digest") {
      const [message] = request.params as [Uint8Array<ArrayBuffer>]

      const digest = await crypto.subtle.digest("SHA-256", message)

      return new Uint8Array(digest)
    }

    if (request.method === "ed25519_verify") {
      const [identity, signature, message] = request.params as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>]

      const material = await crypto.subtle.importKey("raw", identity, "Ed25519", true, ["verify"])

      return await crypto.subtle.verify("Ed25519", material, signature, message)
    }

    throw new RpcMethodNotFoundError()
  }

}

async function main() {
  const url = new URL(location.href)

  const path = url.searchParams.get("path")

  if (path == null)
    throw new Error()

  const server = await RpcHelperServer.setup(path)

  self.addEventListener("message", async (event) => {
    if ("result" in event.data)
      return await server.respondSync(event.data)
    else
      return await server.respond(event.data)
  }, { passive: true })

  self.postMessage({ id: null, result: "pong" })
}

await main()