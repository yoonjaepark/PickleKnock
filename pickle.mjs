import {randomBytes,createHash,timingSafeEqual} from 'node:crypto'
import {readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs'
import {createServer} from 'node:http'
const secret=()=>randomBytes(32).toString('hex')
const hash=s=>createHash('sha256').update(s).digest('hex')
const matches=(s,d)=>typeof s==='string'&&typeof d==='string'&&/^[a-f0-9]{64}$/.test(d)&&timingSafeEqual(Buffer.from(hash(s)),Buffer.from(d))
export function mailbox(file,ttl=1200000,shouldFollow=job=>job?.follow===true){
  let digest,code,expires=0,last=0,current,waiter,session
  try{digest=readFileSync(file,'utf8').trim()}catch(e){if(e.code!=='ENOENT')throw e}
  function status(){
    const paired=!!digest
    const stale=last&&Date.now()-last>360000
    const stage=!paired?'unpaired':current?.claim?'working':current?'queued':waiter?'meeting':!last?'unknown':stale?'late':'idle'
    const message=({unpaired:'연결 필요',working:'안건 검토 중',queued:'조회 대기',meeting:'회의 참여 중',unknown:'첫 조회 대기',late:'조회 지연',idle:'대기 중'})[stage]
    return {ok:paired,mode:'mailbox',stage,lastPoll:last||null,message}
  }
  function issue(){
    const pin=secret()
    code=hash(pin);expires=Date.now()+600000
    return {pin,expires}
  }
  function revoke(){
    rmSync(file,{force:true})
    code=digest=session=undefined;last=0
    waiter?.finish();current?.fail(Error('피클 연결 해제'))
  }
  function ask(job,text,signal=new AbortController().signal,progress=()=>{}){
    if(!digest||current||signal.aborted)return Promise.reject(Error('피클 연결 또는 대기 상태 확인 필요'))
    return new Promise((resolve,reject)=>{
      const id=secret(),until=Date.now()+ttl
      function done(err,value){
        if(current?.id!==id)return
        clearTimeout(timer);signal.removeEventListener('abort',stop)
        current=undefined
        if(err){session=undefined;reject(err)}else resolve(value)
      }
      const stop=()=>done(Error('중지됨'))
      const timer=setTimeout(()=>done(Error('피클 응답 시간 초과')),ttl)
      signal.addEventListener('abort',stop,{once:true})
      current={id,job,text,until,progress,fail:done,reply:value=>done(null,value)}
      progress('피클 조회 대기')
      if(waiter?.job===job)waiter.finish()
    })
  }
  function close(job){
    if(session?.job===job)session=undefined
    if(waiter?.job===job)waiter.finish()
  }
  async function api(req,res){
    res.setHeader('Cache-Control','no-store')
    const send=(n,data={})=>{if(!res.destroyed){res.writeHead(n,{'Content-Type':'application/json'});res.end(JSON.stringify(data))}}
    if(req.url!=='/pickle/v1'||req.method!=='POST'||req.headers.origin||req.headers['content-type']!=='application/json')return send(403)
    const auth=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization||'')?.[1]
    try{
      let raw=''
      req.setEncoding('utf8')
      for await(const s of req){raw+=s;if(raw.length>16000)return send(413)}
      const b=JSON.parse(raw)
      if(b.op==='pair'){
        if(!matches(auth,code)||Date.now()>=expires)return send(401)
        if(current||waiter)return send(409)
        const token=secret(),next=hash(token)
        writeFileSync(file+'.tmp',next,{mode:0o600})
        renameSync(file+'.tmp',file)
        digest=next;code=session=undefined;last=0
        return send(200,{token})
      }
      if(!matches(auth,digest))return send(401)
      if(!['check','claim','reply','wait'].includes(b.op))return send(400)
      const available=()=>Boolean(current&&!current.claim&&Date.now()<current.until)
      if(b.op==='check'){
        last=Date.now()
        return send(200,{pending:available()})
      }
      if(b.op==='wait'){
        if(!session||session.id!==b.after||session.until<=Date.now())return send(200,{pending:false,closed:true})
        if(waiter)return send(409)
        const saved=session
        last=Date.now()
        if(!available())await new Promise(resolve=>{
          function finish(){clearTimeout(timer);res.off('close',finish);waiter=null;resolve()}
          const timer=setTimeout(finish,Math.min(40000,saved.until-Date.now()))
          waiter={job:saved.job,finish};res.once('close',finish)
        })
        return send(200,{pending:session===saved&&available()&&current.job===saved.job,closed:session!==saved||Date.now()>=saved.until})
      }
      if(b.op==='claim'){
        if(!available())return send(409)
        if(b.after&&(!session||session.id!==b.after||session.job!==current.job||session.until<=Date.now()))return send(409)
        current.claim=true;last=Date.now()
        current.progress('피클 검토 중')
        const {id,text,until}=current
        return send(200,{id,text,until})
      }
      if(!current?.claim||current.id!==b.id||Date.now()>=current.until)return send(409)
      if(typeof b.text!=='string'||!b.text.trim()||b.text.length>6000)return send(400)
      const follow=Boolean(shouldFollow(current.job))
      session=undefined
      if(follow)session={job:current.job,id:b.id,until:Date.now()+240000}
      current.reply(b.text.trim())
      return send(200,{accepted:true,follow})
    }catch{return send(400)}
  }
  return {ask,status,issue,revoke,close,server:()=>createServer(api)}
}
