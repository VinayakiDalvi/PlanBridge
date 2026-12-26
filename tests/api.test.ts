import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {openStore,init,seed,type Store} from '../server/db';
import {makeApp} from '../server/app';
import {makeSample} from '../shared/domain';
import {sampleCSV} from '../server/csv';
import type {Server} from 'node:http';
let db:Store,server:Server,base:string,payroll:string,reviewer:string,viewer:string;
async function request(path:string,cookie='',body?:unknown){
 const r=await fetch(base+path,{headers:{...(cookie?{cookie}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
 return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]??''};
}
beforeAll(async()=>{
 db=await openStore('memory://');await init(db);await seed(db);
 server=makeApp(db).listen(0);await new Promise<void>(resolve=>server.once('listening',resolve));
 const addr=server.address();if(!addr||typeof addr==='string')throw Error('Port not found');base='http://127.0.0.1:'+addr.port;
 payroll=(await request('/api/session','',{role:'payroll'})).cookie;
 reviewer=(await request('/api/session','',{role:'reviewer'})).cookie;
 viewer=(await request('/api/session','',{role:'viewer'})).cookie;
},30_000);
afterAll(async()=>{if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));if(db)await db.close()});
describe('API workflow with real embedded PostgreSQL',()=>{
 it('authorizes read requests, pages data and reports seeded statuses',async()=>{
  expect((await request('/api/batches')).status).toBe(401);
  const b=(await request('/api/batches',viewer)).body[0];
  const d=(await request('/api/dashboard?batchId='+b.id+'&status=open&size=10',viewer)).body;
  expect(d.count).toBe(30);expect(d.rows).toHaveLength(10);
  expect(d.summary.find((x:{status:string})=>x.status==='matched').count).toBe(70);
 });
 it('duplicate uploads return same batch; viewer cannot import',async()=>{
  const csv=sampleCSV(makeSample());
  expect((await request('/api/batches',viewer,{name:'same.csv',csv})).status).toBe(403);
  const res=await request('/api/batches',payroll,{name:'same.csv',csv});
  expect(res.status).toBe(200);expect(res.body.duplicate).toBe(true);
  expect((await request('/api/batches',payroll,{name:'bad.csv',csv:'a,b\n1,2'})).status).toBe(400);
 });
 it('rejects invalid corrections and same-role approval, then resolves with audit and export',async()=>{
  const b=(await request('/api/batches',payroll)).body[0];
  const d=(await request('/api/dashboard?batchId='+b.id+'&status=open',payroll)).body;
  const first=d.rows[0];
  const path='/api/cases/'+first.id;
  const invalid=await request(path+'/submit',payroll,{revision:first.revision,correction:{...first.expected,preTax:first.expected.preTax+1},note:'Verified payroll election'});
  expect(invalid.status).toBe(400);
  const submit=await request(path+'/submit',payroll,{revision:first.revision,correction:first.expected,note:'Verified payroll election'});
  expect(submit.status).toBe(200);expect(submit.body.status).toBe('submitted');
  expect((await request(path+'/review',payroll,{revision:submit.body.revision,decision:'approve',note:'Independent evidence reviewed'})).status).toBe(403);
  const approved=await request(path+'/review',reviewer,{revision:submit.body.revision,decision:'approve',note:'Independent evidence reviewed'});
  expect(approved.body.status).toBe('resolved');
  expect((await request(path+'/review',reviewer,{revision:submit.body.revision,decision:'approve',note:'Independent evidence reviewed'})).status).toBe(409);
  const detail=(await request(path,viewer)).body;
  expect(detail.audit.map((x:{action:string})=>x.action)).toEqual(['EXCEPTION_CREATED','CORRECTION_SUBMITTED','CORRECTION_APPROVED']);
  const report=await fetch(base+'/api/batches/'+b.id+'/report',{headers:{cookie:viewer}});expect(report.status).toBe(200);expect((await report.text())).toContain('reconciledUSD');
 });
});
