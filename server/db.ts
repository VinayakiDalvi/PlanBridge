import { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';
import { mkdir } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { makeRoster, makeSample, PLANS, PERIOD, expected, validate, type Contribution, type Participant, type Issue, type Status } from '../shared/domain.js';

export interface DB {query<T=Record<string,unknown>>(sql:string,params?:unknown[]):Promise<{rows:T[]}>}
export type Store=DB&{tx<T>(fn:(db:DB)=>Promise<T>):Promise<T>;close():Promise<void>};
export type CaseRow={id:string;batch_id:string;employee_id:string;name:string;plan_code:string;expected:Contribution|null;actual:Contribution[];issues:Issue[];status:Status;proposal:Contribution|null;proposal_note:string|null;submitted_by:string|null;revision:number;discarded:boolean};
export type Batch={id:string;period:string;filename:string;created_at:string;fingerprint:string;row_count:number};
export async function openStore(location=process.env.DATABASE_URL??process.env.PGLITE_DIR??'data/planbridge'):Promise<Store>{
  if(location.startsWith('postgres://')||location.startsWith('postgresql://')){
    const pool=new Pool({connectionString:location});
    const wrap=(client:{query:(s:string,p?:unknown[])=>Promise<{rows:unknown[]}>}):DB=>({query:async<T>(sql:string,p?:unknown[])=>({rows:(await client.query(sql,p)).rows as T[]})});
    return {...wrap(pool),tx:async<T>(fn:(db:DB)=>Promise<T>)=>{const c=await pool.connect();try{await c.query('BEGIN');const v=await fn(wrap(c));await c.query('COMMIT');return v;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}},close:()=>pool.end()};
  }
  if(location!=='memory://')await mkdir(location,{recursive:true});
  const db=new PGlite(location);
  const wrap=(client:{query:<T>(s:string,p?:unknown[])=>Promise<{rows:T[]}>}):DB=>({query:(sql,params)=>client.query(sql,params)});
  return {...wrap(db),tx:fn=>db.transaction(t=>fn(wrap(t))),close:()=>db.close()};
}
export async function init(db:Store){
  const ddl=[
    'CREATE TABLE IF NOT EXISTS participants (id TEXT PRIMARY KEY, data JSONB NOT NULL)',
    'CREATE TABLE IF NOT EXISTS batches (id TEXT PRIMARY KEY, period TEXT NOT NULL, filename TEXT NOT NULL, fingerprint TEXT UNIQUE NOT NULL, row_count INTEGER NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())',
    "CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES batches(id), employee_id TEXT NOT NULL, name TEXT NOT NULL, plan_code TEXT NOT NULL, expected JSONB, actual JSONB NOT NULL, issues JSONB NOT NULL, status TEXT NOT NULL CHECK(status IN ('matched','open','submitted','resolved')), proposal JSONB, proposal_note TEXT, submitted_by TEXT, revision INTEGER NOT NULL DEFAULT 0, discarded BOOLEAN NOT NULL DEFAULT false, UNIQUE(batch_id,employee_id))",
    'CREATE INDEX IF NOT EXISTS cases_batch_status ON cases(batch_id,status)',
    'CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), action TEXT NOT NULL, actor TEXT NOT NULL, detail JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())',
    'CREATE INDEX IF NOT EXISTS audit_case ON audit(case_id,created_at)'
  ];
  for(const sql of ddl)await db.query(sql);
  await db.tx(async t=>{
    for(const p of makeRoster())await t.query('INSERT INTO participants(id,data) VALUES($1,$2::jsonb) ON CONFLICT(id) DO NOTHING',[p.id,JSON.stringify(p)]);
  });
}
export async function roster(db:DB){return (await db.query<{data:Participant}>('SELECT data FROM participants ORDER BY id')).rows.map(x=>x.data);}
export async function addBatch(db:Store, rows:Contribution[], filename:string, fingerprint:string){
  return db.tx(async t=>{
    const id=randomUUID();
    const inserted=await t.query<{id:string}>('INSERT INTO batches(id,period,filename,fingerprint,row_count) VALUES($1,$2,$3,$4,$5) ON CONFLICT(fingerprint) DO NOTHING RETURNING id',[id,PERIOD,filename,fingerprint,rows.length]);
    if(!inserted.rows.length){const existing=await t.query<{id:string}>('SELECT id FROM batches WHERE fingerprint=$1',[fingerprint]);return {id:existing.rows[0].id,duplicate:true};}
    const people=await roster(t), map=new Map(people.map(p=>[p.id,p])), groups=new Map<string,Contribution[]>();
    rows.forEach(r=>groups.set(r.employeeId,[...(groups.get(r.employeeId)??[]),r]));
    const ids=new Set([...map.keys(),...groups.keys()]);
    for(const employeeId of ids){
      const p=map.get(employeeId),plan=PLANS.find(x=>x.code===p?.planCode),actual=groups.get(employeeId)??[];
      const exp=p&&plan?expected(p,plan):null;
      const issues=validate(p,plan,actual),caseId=randomUUID();
      await t.query('INSERT INTO cases(id,batch_id,employee_id,name,plan_code,expected,actual,issues,status) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9)',[caseId,id,employeeId,p?.name??'Unrecognized record',p?.planCode??actual[0]?.planCode??'—',JSON.stringify(exp),JSON.stringify(actual),JSON.stringify(issues),issues.length?'open':'matched']);
      if(issues.length)await addAudit(t,caseId,'EXCEPTION_CREATED','Validation engine',{codes:issues.map(i=>i.code)});
    }
    return {id,duplicate:false};
  });
}
export async function addAudit(db:DB,id:string,action:string,actor:string,detail:unknown){
  await db.query('INSERT INTO audit(id,case_id,action,actor,detail) VALUES($1,$2,$3,$4,$5::jsonb)',[randomUUID(),id,action,actor,JSON.stringify(detail)]);
}
export async function getCase(db:DB,id:string,lock=false){
  return (await db.query<CaseRow>('SELECT * FROM cases WHERE id=$1'+(lock?' FOR UPDATE':''),[id])).rows[0];
}
export async function seed(db:Store){
  if(!(await db.query('SELECT id FROM batches LIMIT 1')).rows.length){const rows=makeSample();await addBatch(db,rows,'November 2026 · demo payroll.csv',createHash('sha256').update(PERIOD+'\n'+rows.map(r=>JSON.stringify(r)).sort().join('\n')).digest('hex'));}
}
