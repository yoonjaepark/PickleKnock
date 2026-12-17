import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { mailbox } from './pickle.mjs'

const directory = await mkdtemp(join(tmpdir(), 'pickleknock-'))
const box = mailbox(join(directory, 'token.sha256'))
const server = box.server()
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/pickle/v1'
  async function post(op, credential, fields = {}) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
      body: JSON.stringify({ op, ...fields })
    })
    if (!response.ok) throw Error(op + ' returned ' + response.status)
    return response.json()
  }
  const { token } = await post('pair', box.issue().pin)
  const answer = box.ask({}, 'Reply with pong')
  if (!(await post('check', token)).pending) throw Error('Missing task')
  const { id } = await post('claim', token)
  await post('reply', token, { id, text: 'pong' })
  console.log(await answer)
} finally {
  server.close()
  server.closeAllConnections()
  box.revoke()
  await rm(directory, { recursive: true, force: true })
}
