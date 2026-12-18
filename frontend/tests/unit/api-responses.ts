/** A refusal in the API's format. */
export const refusal = (status: number, code: string, message: string, headers?: HeadersInit) =>
  Response.json({ error: { code, message } }, { status, headers })

/** A response the test gives when it chooses to. */
export function deferredResponse() {
  let resolve!: (value: Response) => void
  return { promise: new Promise<Response>(done => { resolve = done }), resolve }
}
