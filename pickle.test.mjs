import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mailbox} from './pickle.mjs'
import {setTimeout as sleep} from 'node:timers/promises'
async function fixture(t,ttl=3000){
  const dir=mkdtempSync(join(tmpdir(),'pbox-')),file=join(dir,'hash')
  const box=mailbox(file,ttl),server=box.server()
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>{server.close();server.closeAllConnections();rmSync(dir,{recursive:true,force:true})})
  let key
  async function call(op,body={},auth=key,code=200){
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/pickle/v1',{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify({op,...body})})
    assert.equal(r.status,code)
    return r.json()
  }
  const pin=box.issue().pin
  await call('check',{},pin,401)
  key=(await call('pair',{},pin)).token
  await call('pair',{},pin,401)
  assert.ok(!readFileSync(file,'utf8').includes(key))
  return {box,dir,call,key}
}
test('claim once, validate id, bound long poll to one meeting and revoke',async t=>{
  const {box,call}=await fixture(t),job={follow:true}
  const ask=()=>box.ask(job,'자료',new AbortController().signal,()=>{})
  const p=ask()
  assert.deepEqual(await call('check'),{pending:true})
  const a=await call('claim')
  await call('claim',{},undefined,409)
  await call('reply',{id:'wrong',text:'x'},undefined,409)
  assert.equal((await call('reply',{id:a.id,text:'once'})).follow,true)
  assert.equal(await p,'once')
  await call('reply',{id:a.id,text:'repeat'},undefined,409)
  const w=call('wait',{after:a.id})
  await sleep(30)
  job.follow=false
  const p2=ask()
  assert.equal((await w).pending,true)
  const b=await call('claim',{after:a.id})
  assert.equal((await call('reply',{id:b.id,text:'two'})).follow,false)
  assert.equal(await p2,'two')
  box.close(job)
  assert.equal((await call('wait',{after:a.id})).closed,true)
  box.revoke()
  await call('check',{},undefined,401)
})
test('expiry and stop reject late replies',async t=>{
  const {box,call}=await fixture(t,100)
  const ac=new AbortController()
  const ask=()=>box.ask({rounds:1},'안건',ac.signal,()=>{})
  await assert.rejects(ask(),/시간 초과/)
  const p=ask(),a=await call('claim')
  ac.abort()
  await assert.rejects(p,/중지됨/)
  await call('reply',{id:a.id,text:'late'},undefined,409)
})
test('follow-up wait crosses five 40s windows, accepts at 239s, expires at 240s',async t=>{
  const {box,call}=await fixture(t,1200000)
  const base=Date.now()
  t.mock.timers.enable({apis:['Date','setTimeout'],now:base})
  for(const deadline of [false,true]){
    const job={follow:true}
    const ask=()=>box.ask(job,'안건',new AbortController().signal,()=>{})
    const p=ask(), {id}=await call('claim')
    assert.equal((await call('reply',{id,text:'초안'})).follow,true)
    await p
    for(let i=1;i<=6;i++){
      const w=call('wait',{after:id})
      for(let k=0;k<50&&box.status().stage!=='meeting';k++)await sleep(2)
      assert.equal(box.status().stage,'meeting')
      if(i===6&&!deadline){
        t.mock.timers.tick(39000)
        job.follow=false
        const follow=ask()
        assert.equal((await w).pending,true)
        const b=await call('claim',{after:id})
        assert.equal((await call('reply',{id:b.id,text:'검토'})).follow,false)
        assert.equal(await follow,'검토')
      }else{
        t.mock.timers.tick(40000)
        assert.deepEqual(await w,{pending:false,closed:i===6})
      }
    }
    box.close(job)
  }
})
