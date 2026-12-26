const sec=+process.argv[2]
const [t]=await (await fetch('http://127.0.0.1:9229/json')).json()
const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r)
let id=0;const w={};ws.onmessage=e=>{const m=JSON.parse(e.data);w[m.id]?.(m.result)}
const c=(method,params={})=>new Promise(r=>{w[++id]=r;ws.send(JSON.stringify({id,method,params}))})
await c('Profiler.enable');await c('Profiler.start');await new Promise(r=>setTimeout(r,sec*1000))
const {profile:p}=await c('Profiler.stop');const self={},fn={},n=new Map(p.nodes.map(x=>[x.id,x]));let tot=0
p.samples.forEach((s,i)=>{const d=p.timeDeltas[i],f=n.get(s).callFrame;if(f.functionName==='(idle)')return;tot+=d
const k=f.url.match(/.*node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1]??(f.url.startsWith('node:')?'node':f.url?'app':f.functionName);self[k]=(self[k]??0)+d
const q=`${f.functionName||'anon'} ${f.url.split('/').slice(-2).join('/')}:${f.lineNumber+1}`;fn[q]=(fn[q]??0)+d})
const top=(o,k)=>Object.entries(o).sort((a,b)=>b[1]-a[1]).slice(0,k).map(([a,b])=>`${(b/tot*100).toFixed(1)}% ${a}`)
console.log(top(self,9).join(' | '));console.log('   '+top(fn,14).join('\n   '));process.exit()
