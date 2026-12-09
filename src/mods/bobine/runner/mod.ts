// deno-lint-ignore-file no-unused-vars no-explicit-any

import { base16 } from "@/libs/base16/mod.ts";
import { meter } from "@/libs/metering/mod.ts";
import { Nullable } from "@/libs/nullable/mod.ts";
import { RpcHelperClient } from "@/mods/bobine/helper/mod.ts";
import { Readable, Writable } from "@hazae41/binary";
import { RpcError } from "@hazae41/jsonrpc";
import { keccak256 } from "@hazae41/keccak256";
import { secp256k1 } from "@hazae41/secp256k1";
import * as Wasm from "@hazae41/wasm";
import { Packed } from "@hazae41/webpack";
import { Buffer } from "node:buffer";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

export interface Proof {
  readonly module: string,
  readonly method: string,
  readonly params: unknown[]

  readonly result: unknown,
  readonly sparks: bigint

  readonly reads: [string, Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>][]
  readonly writes: [string, Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>][]

  readonly logs: string[]
}

export class Runner {

  private constructor(
    readonly uuid: string,
    readonly path: string,
    readonly help: RpcHelperClient
  ) { }

  static async setup(path: string) {
    const help = await RpcHelperClient.spawn(path)

    const uuid = await help.request<string>({ method: "bob_uuid" })

    return new Runner(uuid, path, help)
  }

  async create(code: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>) {
    return await this.help.request<string>({ method: "bob_create", params: [code, salt] })
  }

  createSync(code: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>) {
    return this.help.requestSync<string>({ method: "bob_create", params: [code, salt] })
  }

  async execute(module: string, method: string, params: unknown[], target?: Nullable<bigint>) {
    return await this.#run(1, module, method, params, target)
  }

  async simulate(module: string, method: string, params: unknown[], target?: Nullable<bigint>) {
    return await this.#run(2, module, method, params, target)
  }

  async #run(mode: number, module: string, method: string, params: unknown[], target?: Nullable<bigint>): Promise<Proof> {
    let sparks = 0n

    const exports: WebAssembly.Imports = {}

    const logs = new Array<string>()

    const caches = new Map<string, Map<unknown, unknown>>()

    const reads = new Array<[string, Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>]>()
    const writes = new Array<[string, Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>]>()

    const consume = (amount: number) => {
      sparks += BigInt(amount)

      if (process.env.NODE_ENV === "development")
        return
      if (target == null)
        return

      if (sparks > target)
        throw new RpcError(-32002, "Out of sparks")

      return
    }

    const load = (module: string): WebAssembly.WebAssemblyInstantiatedSource => {
      const current: WebAssembly.WebAssemblyInstantiatedSource = {} as any

      caches.set(module, new Map())

      const imports: WebAssembly.Imports = {}

      imports["env"] = {
        mode: mode,
        abort: (...args: unknown[]): void => {
          return
        },
        uuid: (): string => {
          return this.uuid
        },
        panic: (message: string): never => {
          throw new Error(message)
        },
      }

      imports["sparks"] = {
        consume: (amount: number): void => {
          consume(amount >>> 0)
        }
      }

      imports["console"] = {
        log: (text: string): void => {
          logs.push(text)

          console.log(text)

          return
        }
      }

      imports["blobs"] = {
        save: (offset: number, length: number): Uint8Array<ArrayBuffer> => {
          const { memory } = current.instance.exports as { memory: WebAssembly.Memory }

          const view = new Uint8Array(memory.buffer, offset >>> 0, length >>> 0)

          return view.slice()
        },
        load: (blob: Uint8Array<ArrayBuffer>, offset: number): void => {
          const { memory } = current.instance.exports as { memory: WebAssembly.Memory }

          const view = new Uint8Array(memory.buffer, offset >>> 0, blob.length)

          view.set(blob)
        },
        create: (length: number): Uint8Array<ArrayBuffer> => {
          return new Uint8Array(length)
        },
        length: (blob: Uint8Array<ArrayBuffer>): number => {
          return blob.length
        },
        concat: (left: Uint8Array<ArrayBuffer>, right: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
          const concat = new Uint8Array(left.length + right.length)

          concat.set(left, 0)
          concat.set(right, left.length)

          return concat
        },
        equals: (left: Uint8Array<ArrayBuffer>, right: Uint8Array<ArrayBuffer>): boolean => {
          return !Buffer.compare(left, right)
        },
        includes: (haystack: Uint8Array<ArrayBuffer>, needle: Uint8Array<ArrayBuffer>): boolean => {
          return haystack.toHex().includes(needle.toHex())
        },
        slice: (blob: Uint8Array<ArrayBuffer>, start: number, end: number): Uint8Array<ArrayBuffer> => {
          return blob.slice(start >>> 0, end >>> 0)
        },
        from_base16: (text: string): Uint8Array<ArrayBuffer> => {
          return Uint8Array.fromHex(text)
        },
        to_base16: (blob: Uint8Array<ArrayBuffer>): string => {
          return blob.toHex()
        },
        from_base64: (text: string): Uint8Array<ArrayBuffer> => {
          return Uint8Array.fromBase64(text)
        },
        to_base64: (blob: Uint8Array<ArrayBuffer>): string => {
          return blob.toBase64()
        },
        encode: (value: unknown): Uint8Array<ArrayBuffer> => {
          return Packed.encode(value)
        },
        decode: (blob: Uint8Array<ArrayBuffer>): unknown => {
          return Packed.decode(blob)
        }
      }

      imports["texts"] = {
        length: (text: string): number => {
          return new TextEncoder().encode(text).length
        },
        concat: (left: string, right: string): string => {
          return left + right
        },
        equals: (left: string, right: string): boolean => {
          return left === right
        },
        includes: (haystack: string, needle: string): boolean => {
          return haystack.includes(needle)
        },
        slice: (text: string, start: number, end: number): string => {
          return text.slice(start >>> 0, end >>> 0)
        },
        from_utf8: (bytes: Uint8Array<ArrayBuffer>): string => {
          return new TextDecoder().decode(bytes)
        },
        to_utf8: (text: string): Uint8Array<ArrayBuffer> => {
          return new TextEncoder().encode(text)
        },
        to_uppercase: (text: string): string => {
          return text.toUpperCase()
        },
        to_lowercase: (text: string): string => {
          return text.toLowerCase()
        },
        trim: (text: string): string => {
          return text.trim()
        }
      }

      imports["tuples"] = {
        create: (...values: Array<unknown>): Array<unknown> => {
          return values
        },
        length: (tuple: Array<unknown>): number => {
          return tuple.length
        },
        get(tuple: Array<unknown>, index: number): Nullable<[unknown]> {
          const i = index >>> 0

          if (tuple[i] === undefined)
            return null

          return [tuple[i]]
        },
        set(tuple: Array<unknown>, index: number, value: unknown): void {
          tuple[index >>> 0] = value
        },
        concat: (left: Array<unknown>, right: Array<unknown>): Array<unknown> => {
          return [...left, ...right]
        },
        slice(tuple: Array<unknown>, start: number, until: number): Array<unknown> {
          return tuple.slice(start >>> 0, until >>> 0)
        }
      }

      imports["records"] = {
        create: (): Record<string, unknown> => {
          return {}
        },
        get(record: Record<string, unknown>, key: string): Nullable<[unknown]> {
          if (record[key] === undefined)
            return null
          else
            return [record[key]]
        },
        set(record: Record<string, unknown>, key: string, value: unknown): void {
          record[key] = value
        },
        concat: (left: Record<string, unknown>, right: Record<string, unknown>): Record<string, unknown> => {
          return { ...left, ...right }
        },
        entries: (record: Record<string, unknown>): [string, unknown][] => {
          return Object.entries(record)
        }
      }

      imports["wraps"] = {
        wrap: (value: unknown) => {
          return [value]
        },
        unwrap: (value: [unknown]) => {
          return value[0]
        }
      }

      imports["bigints"] = {
        identity: (value: bigint): bigint => {
          return value
        },
        zero: (): bigint => {
          return 0n
        },
        one: (): bigint => {
          return 1n
        },
        two: (): bigint => {
          return 2n
        },
        three: (): bigint => {
          return 3n
        },
        four: (): bigint => {
          return 4n
        },
        five: (): bigint => {
          return 5n
        },
        six: (): bigint => {
          return 6n
        },
        seven: (): bigint => {
          return 7n
        },
        eight: (): bigint => {
          return 8n
        },
        nine: (): bigint => {
          return 9n
        },
        ten: (): bigint => {
          return 10n
        },
        inc: (value: bigint): bigint => {
          return value + 1n
        },
        dec: (value: bigint): bigint => {
          return value - 1n
        },
        neg: (value: bigint): bigint => {
          return -value
        },
        abs: (value: bigint): bigint => {
          return value < 0n ? -value : value
        },
        add: (left: bigint, right: bigint): bigint => {
          return left + right
        },
        sub: (left: bigint, right: bigint): bigint => {
          return left - right
        },
        mul: (left: bigint, right: bigint): bigint => {
          return left * right
        },
        div: (left: bigint, right: bigint): bigint => {
          return left / right
        },
        pow: (left: bigint, right: bigint): bigint => {
          return left ** right
        },
        mod: (left: bigint, right: bigint): bigint => {
          return left % right
        },
        lt: (left: bigint, right: bigint): boolean => {
          return left < right
        },
        lte: (left: bigint, right: bigint): boolean => {
          return left <= right
        },
        gt: (left: bigint, right: bigint): boolean => {
          return left > right
        },
        gte: (left: bigint, right: bigint): boolean => {
          return left >= right
        },
        eq: (left: bigint, right: bigint): boolean => {
          return left === right
        },
        neq: (left: bigint, right: bigint): boolean => {
          return left !== right
        },
        min: (left: bigint, right: bigint): bigint => {
          return left < right ? left : right
        },
        max: (left: bigint, right: bigint): bigint => {
          return left > right ? left : right
        },
        from_base16: (text: string): bigint => {
          return BigInt("0x0" + text)
        },
        to_base16: (bigint: bigint): string => {
          return base16.padStart(bigint.toString(16))
        },
        from_base10: (text: string): bigint => {
          return BigInt(text)
        },
        to_base10: (bigint: bigint): string => {
          return bigint.toString()
        }
      }

      imports["modules"] = {
        self: (): string => {
          return module
        },
        load: (module: string): Uint8Array<ArrayBuffer> => {
          return readFileSync(join(this.path, "scripts", `${module}.wasm`))
        },
        call: (module: string, method: string, params: Array<unknown>): [unknown] => {
          if (exports[module] == null)
            load(module)

          if (typeof exports[module][method] !== "function")
            throw new Error("Method not found")

          return [exports[module][method](...params)]
        },
        create: (code: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>): string => {
          consume(code.length + salt.length)

          const module = this.createSync(code, salt)

          return module
        }
      }

      imports["storage"] = {
        set: (key: unknown, fresh: unknown): void => {
          const cache = caches.get(module)!

          cache.set(key, fresh)

          const keyAsRaw = Packed.encode(key)

          const valueAsRaw = Packed.encode(fresh)

          writes.push([module, keyAsRaw, valueAsRaw])

          return
        },
        get: (key: unknown): Nullable<[unknown]> => {
          const cache = caches.get(module)!

          const stale = cache.get(key)

          if (stale != null)
            return [stale]

          const keyAsRaw = Packed.encode(key)

          const valueAsRaw = this.help.requestSync<Nullable<Uint8Array<ArrayBuffer>>>({ method: "storage_get", params: [module, keyAsRaw] })

          if (valueAsRaw == null)
            return null

          reads.push([module, keyAsRaw, valueAsRaw])

          const fresh = Packed.decode(valueAsRaw)

          cache.set(key, fresh)

          return [fresh]
        }
      }

      imports["symbols"] = {
        create: (): symbol => {
          return Symbol()
        }
      }

      const vals = new Array<unknown>()
      const ptrs = new Map<unknown, number>()

      imports["pointers"] = {
        numerize: (val: unknown): number => {
          const stale = ptrs.get(val)

          if (stale != null)
            return stale

          const fresh = vals.push(val) - 1

          ptrs.set(val, fresh)

          return fresh
        },
        denumerize: (ptr: number): Nullable<[unknown]> => {
          const val = vals.at(ptr >>> 0)

          if (val === undefined)
            return null

          return [val]
        }
      }

      imports["sha256"] = {
        digest: (message: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
          consume(message.length)

          const digest = this.help.requestSync<Uint8Array<ArrayBuffer>>({ method: "sha256_digest", params: [message] })

          return digest
        }
      }

      imports["keccak256"] = {
        digest: (message: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
          consume(message.length)

          const digest = keccak256.digest(message)

          return digest
        }
      }

      imports["ed25519"] = {
        verify: (identity: Uint8Array<ArrayBuffer>, signature: Uint8Array<ArrayBuffer>, message: Uint8Array<ArrayBuffer>): boolean => {
          consume(identity.length + signature.length + message.length)

          const verified = this.help.requestSync<boolean>({ method: "ed25519_verify", params: [identity, signature, message] })

          return verified
        }
      }

      imports["secp256k1"] = {
        recover: (signature: Uint8Array<ArrayBuffer>, digest: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
          consume(signature.length + digest.length)

          const $signature = secp256k1.Signature.import(signature)
          const $publickey = secp256k1.PublicKey.recover(digest, $signature)

          return $publickey.export(false)
        }
      }

      let meteredCodeAsRaw: Uint8Array<ArrayBuffer>

      if (target == null) {
        meteredCodeAsRaw = readFileSync(join(this.path, "scripts", `${module}.wasm`))
      } else if (existsSync(join(this.path, "scripts", `${module}.metered.wasm`))) {
        meteredCodeAsRaw = readFileSync(join(this.path, "scripts", `${module}.metered.wasm`))
      } else {
        const codeAsRaw = readFileSync(join(this.path, "scripts", `${module}.wasm`))

        const codeAsWasm = Readable.readFromBytes(Wasm.Module, codeAsRaw)

        meter(codeAsWasm, "sparks", "consume")

        meteredCodeAsRaw = Writable.writeToBytes(codeAsWasm)

        writeFileSync(join(this.path, "scripts", `${module}.metered.wasm`), meteredCodeAsRaw)
      }

      const meteredCodeAsModule = new WebAssembly.Module(meteredCodeAsRaw)

      for (const descriptor of WebAssembly.Module.imports(meteredCodeAsModule)) {
        if (imports[descriptor.module] != null) {
          // NOOP
          continue
        }

        if (exports[descriptor.module] != null) {
          imports[descriptor.module] = exports[descriptor.module]
          continue
        }

        const { instance } = load(descriptor.module)

        imports[descriptor.module] = instance.exports

        continue
      }

      const meteredCodeAsInstance = new WebAssembly.Instance(meteredCodeAsModule, imports)

      current.instance = meteredCodeAsInstance
      current.module = meteredCodeAsModule

      exports[module] = meteredCodeAsInstance.exports

      return current
    }

    const { instance } = load(module)

    if (typeof instance.exports[method] !== "function")
      throw new Error("Method not found")

    const result = await instance.exports[method](...params)

    if (mode !== 1)
      return { module, method, params, logs, reads, writes, result, sparks }
    if (!writes.length)
      return { module, method, params, logs, reads, writes, result, sparks }

    this.help.requestSync({ method: "storage_set", params: [module, method, params, writes] })

    return { module, method, params, logs, reads, writes, result, sparks }
  }

}