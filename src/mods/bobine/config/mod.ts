import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class Config<T> {

  constructor(
    readonly path: string,
    readonly data: Partial<T>
  ) { }

  static read<T>(path: string) {
    const file = join(path, "config.json")

    if (!existsSync(file))
      return new Config<T>(path, {})

    const text = readFileSync(file, "utf8")
    const data = JSON.parse(text)

    return new Config<T>(path, data)
  }

  [Symbol.dispose]() {
    const { path, data } = this

    const file = join(path, "config.json")
    const text = JSON.stringify(data, null, 2)

    writeFileSync(file, text, "utf8")
  }

}