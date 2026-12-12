// AsyncLocalStorage for the browser. The Scribe server and the Ledger routes keep the state of a
// request in it. A browser has no async context, so this shim keeps one store until the promise
// of `run` ends. That is correct only when one request runs at a time: the in-page server of the
// app sends its requests one at a time (../backend.ts).
export class AsyncLocalStorage<T> {
  #store: T | undefined

  getStore(): T | undefined {
    return this.#store
  }

  run<R>(store: T, fn: (...args: any[]) => R, ...args: any[]): R {
    const previous = this.#store
    this.#store = store
    let result: R
    try {
      result = fn(...args)
    } catch (error) {
      this.#store = previous
      throw error
    }
    if (result instanceof Promise) {
      return result.finally(() => {
        this.#store = previous
      }) as R
    }
    this.#store = previous
    return result
  }
}
