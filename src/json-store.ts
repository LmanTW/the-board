import { Serial } from "./serial.js"

export type Storage = {
  get(key: string): Promise<unknown>
  set(key: string, value: any): Promise<void>
}

export class JsonStore<T> {
  private serial = new Serial()

  constructor(
    protected storage: Storage,
    protected key: string,
  ) {}

  protected exclusive<R>(run: () => Promise<R>): Promise<R> {
    return this.serial.run(run)
  }

  protected readRaw() {
    return this.storage.get(this.key) as Promise<T | undefined>
  }

  protected persist(value: T) {
    return this.storage.set(this.key, value)
  }
}

export const globalState = <T>(name: string, init: () => T): T => {
  const key = Symbol.for(`the-board.${name}`)
  const holder = globalThis as unknown as Record<symbol, T | undefined>
  return (holder[key] ??= init())
}
