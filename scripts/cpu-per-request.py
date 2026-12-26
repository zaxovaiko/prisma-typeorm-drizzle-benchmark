import subprocess,json,re
P='ormprepared'
V={'prisma':('prisma',3001,''),'prisma-named':('prisma-named',3005,''),'prisma8':('prisma8',3004,''),'prisma8-prepared':('prisma8',3004,'/prepared'),'prisma8-sql':('prisma8',3004,'/prepared-sql'),'typeorm':('typeorm',3002,''),'drizzle':('drizzle',3003,''),'drizzle-prepared':('drizzle',3003,'/prepared')}
VU={'simple-lookup':500,'relations':500,'cursor':500}
sh=lambda *a:subprocess.run(a,capture_output=True,text=True).stdout
cpu=lambda c:int(re.search(r'usage_usec (\d+)',sh('docker','exec',f'{P}-{c}-1','cat','/sys/fs/cgroup/cpu.stat'))[1])/1000
sh('docker','run','-d','--rm','--name',f'{P}-k6','--network',f'{P}_default','--cpuset-cpus','4-5','-e','N_USERS=2000','-e','N_POSTS=20000',f'{P}-k6-runner','sleep','900')
def k6(o,s,d):
    a,p,x=V[o]
    sh('docker','exec','-e',f'BASE_URL=http://{a}-api:{p}{x}','-e',f'ORM={o}','-e',f'SCENARIO={s}','-e',f'HOLD_SECONDS={d}',f'{P}-k6','k6','run','--quiet','scenarios.js')
    return json.loads(sh('docker','exec',f'{P}-k6','cat',f'/results/{o}-{s}.json'))['metrics']['http_reqs']['values']
for s in VU:
    for o in V:
        if o=='prisma8-sql' and s!='simple-lookup': continue
        k6(o,s,2); a=V[o][0]; x,y=cpu(a+'-api'),cpu('postgres'); r=k6(o,s,5); n=r['count']
        print(f"{s:15}{o:18}{r['rate']:7.0f} rps  api {(cpu(a+'-api')-x)/n:.3f} ms  pg {(cpu('postgres')-y)/n:.3f} ms",flush=True)
sh('docker','rm','-f',f'{P}-k6')
