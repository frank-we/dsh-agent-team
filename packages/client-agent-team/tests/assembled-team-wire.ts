/**
 * The served page's wire, spoken from this process: the launch-token redirect that mints the browser
 * cookie, and the `client-request` / `server-response` envelopes the page's own caller posts.
 *
 * Kept apart from `assembled-team-host.ts` because the jsdom journey reads the Host back through the
 * same functions, and that module loads `profile-boot` - a node-only entry.
 */
/** One authenticated RPC answer, as the served page's own caller would read it. */
export interface FixtureAnswer {
  readonly ok: boolean
  readonly value?: unknown
  readonly error?: { readonly code: string; readonly message: string }
}

/**
 * Exchange the Host's launch token for the browser cookie a served page gets.
 *
 * The Host mints this cookie only on the index route, in answer to the one-time
 * token `authenticatedUrl()` adds; `/api` then admits the cookie and nothing
 * else. The fixture logs in the way `dsh web` prints its URL, so the journey
 * carries the same credential a real browser would.
 * @param ctx - the settled Host context.
 * @param origin - the bound origin.
 * @returns the `name=value` cookie pair for `/api` and the multiplexed stream.
 */
export async function loginCookie(ctx: { get(name: string): unknown }, origin: string): Promise<string> {
  const connection = ctx.get('connection') as { authenticatedUrl(baseUrl: string): string } | undefined
  if (connection === undefined) throw new Error('assembled team host: the Host exposes no connection service')
  const response = await fetch(connection.authenticatedUrl(origin), { redirect: 'manual' })
  const cookies = response.headers.getSetCookie().map(entry => entry.split(';', 1)[0] ?? '')
    .filter(entry => entry !== '')
  if (cookies.length === 0) {
    throw new Error(`assembled team host: the launch-token redirect minted no cookie (HTTP ${String(response.status)})`)
  }
  return cookies.join('; ')
}

/**
 * Post one logical Client request through the Host's `/api` channel.
 *
 * This is the served page's own wire format - `client-request` in, `server-response`
 * out - posted as that page's cookie-authenticated fetch, so the answer is the
 * answer the journey's transport receives.
 * @param origin - the bound origin.
 * @param cookie - the browser cookie from {@link loginCookie}.
 * @param endpoint - the Remote method, e.g. `agentTeam/submitAgentProfile`.
 * @param payload - the request value.
 * @returns the decoded result envelope.
 */
export async function callHost(origin: string, cookie: string, endpoint: string, payload: unknown): Promise<FixtureAnswer> {
  const response = await fetch(`${origin}/api/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    // One Remote method takes exactly one plain-object `args` field on the wire.
    body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: endpoint, payload: { args: payload } }),
  })
  if (!response.ok) throw new Error(`assembled team host: ${endpoint} answered HTTP ${String(response.status)}`)
  const envelope = await response.json() as { type?: string; result?: { ok?: boolean; value?: unknown; error?: { code: string; message: string } } }
  const result = envelope.result
  if (envelope.type !== 'server-response' || result === undefined) {
    throw new Error(`assembled team host: ${endpoint} answered a malformed envelope`)
  }
  return result.ok === true
    ? { ok: true, value: result.value }
    : { ok: false, ...(result.error === undefined ? {} : { error: result.error }) }
}

