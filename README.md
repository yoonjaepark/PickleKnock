# PickleKnock

A small self-hosted mailbox that lets an agent pick up a text request and send its answer back to the calling application. One Node.js process serves one agent and one outstanding request. The agent initiates HTTP connections.

## Try locally

Use Node.js 22.13 or later. Run `npm test` and `npm run demo` from this directory. The demo pairs a simulated agent over loopback and prints `pong`. No dependencies or account required.

## Connect your application

Import `mailbox` from `./pickle.mjs`. Create a private, writable directory for the credential hash. Use one mailbox process per hash file.

```js
const box = mailbox('/path/to/private/token.sha256')
box.server().listen(9080, '127.0.0.1')
const { pin } = box.issue()
```

Deliver the single-use PIN privately to the agent within ten minutes. For remote access, put the loopback listener behind an HTTPS reverse proxy. Only expose the agent route. Keep issuance, revocation and task submission inside the trusted application.

Call `await box.ask(job, text, signal, onProgress)` after pairing. The signal and progress callback are optional. Concurrent submissions reject. Requests expire after 20 minutes by default. Pass a timeout in milliseconds as the second mailbox argument to change it. Only the credential digest survives a process restart. Call `box.status()` for the last poll and current stage, and `box.revoke()` to disconnect.

## Agent protocol

POST JSON to `/pickle/v1` using `Content-Type: application/json` and `Authorization: Bearer <credential>`. Use a server-side HTTP client without an Origin header. Pair with the PIN, then store the returned token in the agent's secret store and use it for subsequent calls.

| Request body | Successful response |
| --- | --- |
| `{"op":"pair"}` | `{token}` |
| `{"op":"check"}` | `{pending}` |
| `{"op":"claim"}` | `{id,text,until}` |
| `{"op":"reply","id":"…","text":"…"}` | `{accepted,follow}` |
| `{"op":"wait","after":"…"}` | `{pending,closed}` |

Schedule `check` in your agent, for example every five minutes. When pending, claim once, handle the text and send a reply of up to 6,000 characters. A 409 means the request is unavailable or the ID is stale. After an uncertain reply delivery, consult the host application's state before repeating side effects.

For a two-turn exchange, use the same job object for both submissions. Set `job.follow = true` before the first reply and clear it before submitting the final turn. On `follow: true` the agent can wait with the previous reply ID, repeating after an empty open response. Each wait lasts at most 40 seconds, within a four-minute window. When pending, pass the same `after` to claim. Stop on closed. The host can end the exchange with `box.close(job)`. An existing host can supply its own follow-up predicate as the third argument to `mailbox`.

## License

MIT.
