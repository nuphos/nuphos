export type Env = { Variables?: object }

export type Context<E extends Env = Env> = {
  var: Readonly<E['Variables']>
  req: { param(name: string): string; param(): Record<string, string> }
}

type Handler<E extends Env> = (c: Context<E>) => unknown

export declare class Hono<E extends Env = Env> {
  get(path: string, ...handlers: Handler<E>[]): this
  post(path: string, ...handlers: Handler<E>[]): this
  use(...handlers: Handler<E>[]): this
  on(method: string[], path: string, ...handlers: Handler<E>[]): this
  route(path: string, app: Hono<E>): this
  request(path: string): Promise<Response>
  fetch(request: Request): Promise<Response>
  routes: { method: string; path: string }[]
}
