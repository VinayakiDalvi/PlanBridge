import express, {type Request,type Response,type NextFunction} from 'express';
import { z } from 'zod';
import { randomUUID,createHash } from 'node:crypto';
import { join } from 'node:path';
import { contributionSchema,PLANS,makeSample,PERIOD,total,type Participant } from '../shared/domain.js';
import { validate } from '../shared/domain.js';
import { parseCSV,sampleCSV,reportCSV } from './csv.js';
import { addBatch,addAudit,getCase,roster,type Store,type CaseRow,type Batch } from './db.js';

const roles=z.enum(['payroll','reviewer','viewer']);
type Role=z.infer<typeof roles>;
class HttpError extends Error{constructor(public status:number,message:string){super(message)}}
const requireCase=(r:CaseRow|undefined)=>{if(!r)throw new HttpError(404,'Exception not found');return r};
const filename=z.string().min(1).max(160).regex(/^[^/\\\r\n]+$/);
const querySchema=z.object({batchId:z.string().uuid(),status:z.enum(['all','matched','open','submitted','resolved']).default('all'),plan:z.string().max(40).default('all'),search:z.string().max(120).default(''),page:z.coerce.number().int().min(1).default(1),size:z.coerce.number().int().min(1).max(100).default(15)});
const proposalSchema=z.object({revision:z.number().int().nonnegative(),correction:contributionSchema.nullable(),note:z.string().trim().min(8).max(500)});
const reviewSchema=z.object({revision:z.number().int().nonnegative(),decision:z.enum(['approve','return']),note:z.string().trim().min(8).max(500)});
export function makeApp(db:Store){
 const app=express(); app.disable('x-powered-by'); app.use(express.json({limit:'5mb'}));
 app.use((_,res,next)=>{res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','no-store');next();});
 const sessions=new Map<string,Role>();
 function role(req:Request){const token=req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith('pb_session='))?.slice(11);return token?sessions.get(token):undefined}
 function allowed(req:Request,roles:Role[]){const r=role(req);if(!r)throw new HttpError(401,'Choose a demo role to continue.');if(!roles.includes(r))throw new HttpError(403,'This role does not have permission to perform this action.');return r}
 const signedIn=(req:Request,res:Response,next:NextFunction)=>{try{allowed(req,['payroll','reviewer','viewer']);next()}catch(e){next(e)}};
 app.get('/api/health',(_,res)=>res.json({ok:true}));
 app.post('/api/session',(req,res)=>{const r=roles.parse(req.body.role);const token=randomUUID();sessions.set(token,r);res.cookie('pb_session',token,{httpOnly:true,sameSite:'strict',maxAge:8*60*60*1000,path:'/'});res.json({role:r})});
 app.get('/api/session',(req,res)=>res.json({role:role(req)??null}));
 app.use('/api',signedIn);
 app.get('/api/plans',(_,res)=>res.json(PLANS));
 app.get('/api/batches',async(_,res)=>res.json((await db.query<Batch>('SELECT * FROM batches ORDER BY created_at DESC')).rows));
 app.get('/api/sample',(_,res)=>{res.type('text/csv');res.attachment('planbridge-sample.csv');res.send(sampleCSV(makeSample()))});
 app.post('/api/batches',async(req,res)=>{
   allowed(req,['payroll']);
   const {csv,name}=z.object({csv:z.string().min(1).max(4_000_000),name:filename}).parse(req.body);
   let rows;try{rows=parseCSV(csv)}catch(e){throw new HttpError(400,e instanceof Error?e.message:'Invalid CSV')}
   const canonical=rows.map(r=>JSON.stringify(r)).sort().join('\n');
   const fingerprint=createHash('sha256').update(PERIOD+'\n'+canonical).digest('hex');
   const result=await addBatch(db,rows,name,fingerprint);res.status(result.duplicate?200:201).json(result);
 });
 app.get('/api/dashboard',async(req,res)=>{
   const q=querySchema.parse(req.query);
   const batch=(await db.query<Batch>('SELECT * FROM batches WHERE id=$1',[q.batchId])).rows[0];if(!batch)throw new HttpError(404,'Batch not found');
   const summary=(await db.query<{status:string;count:number}>('SELECT status, count(*)::int AS count FROM cases WHERE batch_id=$1 GROUP BY status',[q.batchId])).rows;
   const totals=(await db.query<{expected:number;accepted:number}>(
    "SELECT COALESCE(SUM(COALESCE((expected->>'preTax')::int,0)+COALESCE((expected->>'roth')::int,0)+COALESCE((expected->>'employer')::int,0)),0)::float8 AS expected,COALESCE(SUM(CASE WHEN status IN ('matched','resolved') AND NOT discarded THEN COALESCE((COALESCE(proposal,actual->0)->>'preTax')::int,0)+COALESCE((COALESCE(proposal,actual->0)->>'roth')::int,0)+COALESCE((COALESCE(proposal,actual->0)->>'employer')::int,0) ELSE 0 END),0)::float8 AS accepted FROM cases WHERE batch_id=$1",[q.batchId])).rows[0];
   const issueCounts=(await db.query<{code:string;count:number}>("SELECT i->>'code' AS code, count(*)::int AS count FROM cases CROSS JOIN LATERAL jsonb_array_elements(issues) AS i WHERE batch_id=$1 AND status IN ('open','submitted') GROUP BY i->>'code' ORDER BY count DESC, code",[q.batchId])).rows;
   const params:unknown[]=[q.batchId];let where='batch_id=$1';
   if(q.status!=='all'){params.push(q.status);where+=' AND status=$'+params.length}
   if(q.plan!=='all'){params.push(q.plan);where+=' AND plan_code=$'+params.length}
   if(q.search){params.push('%'+q.search.replace(/[\\%_]/g,m=>'\\'+m)+'%');where+=' AND (employee_id ILIKE $'+params.length+' OR name ILIKE $'+params.length+')'}
   const count=(await db.query<{count:number}>('SELECT count(*)::int AS count FROM cases WHERE '+where,params)).rows[0].count;
   const rows=(await db.query<CaseRow>('SELECT * FROM cases WHERE '+where+' ORDER BY employee_id LIMIT $'+(params.length+1)+' OFFSET $'+(params.length+2),[...params,q.size,(q.page-1)*q.size])).rows;
   res.json({batch,summary,totals,issueCounts,rows,count,page:q.page,size:q.size});
 });
 app.get('/api/cases/:id',async(req,res)=>{const record=requireCase(await getCase(db,req.params.id));const audit=(await db.query('SELECT action,actor,detail,created_at FROM audit WHERE case_id=$1 ORDER BY created_at,id',[record.id])).rows;res.json({record,audit})});
 app.post('/api/cases/:id/submit',async(req,res)=>{
   const actor=allowed(req,['payroll']);const input=proposalSchema.parse(req.body);
   const result=await db.tx(async t=>{
     const record=requireCase(await getCase(t,req.params.id,true));
     if(record.status!=='open'||record.revision!==input.revision)throw new HttpError(409,'This record changed. Refresh and try again.');
     const p=(await t.query<{data:Participant}>('SELECT data FROM participants WHERE id=$1',[record.employee_id])).rows[0]?.data;
     const plan=PLANS.find(x=>x.code===p?.planCode);
     if(!p){if(input.correction!==null)throw new HttpError(400,'Unknown participant may only be proposed for exclusion; do not invent a participant.');}
     else {if(!input.correction||input.correction.employeeId!==p.id)throw new HttpError(400,'Provide a corrected entry for this participant.');
       const issues=validate(p,plan,[input.correction]);if(issues.length)throw new HttpError(400,issues.map(i=>i.message).join(' '));}
     await t.query("UPDATE cases SET proposal=$1::jsonb,proposal_note=$2,submitted_by=$3,status='submitted',revision=revision+1 WHERE id=$4",[JSON.stringify(input.correction),input.note,actor,record.id]);
     await addAudit(t,record.id,'CORRECTION_SUBMITTED',actor,{note:input.note,correction:input.correction});
     return getCase(t,record.id);
   });res.json(result);
 });
 app.post('/api/cases/:id/review',async(req,res)=>{
   const actor=allowed(req,['reviewer']);const input=reviewSchema.parse(req.body);
   const result=await db.tx(async t=>{
     const record=requireCase(await getCase(t,req.params.id,true));
     if(record.status!=='submitted'||record.revision!==input.revision)throw new HttpError(409,'The proposal is no longer pending review.');
     if(record.submitted_by===actor)throw new HttpError(403,'Submitter cannot approve their own correction.');
     const changed=input.decision==='approve';
     await t.query("UPDATE cases SET status=$1,discarded=$2,revision=revision+1 WHERE id=$3",[changed?'resolved':'open',changed&&record.proposal===null,record.id]);
     await addAudit(t,record.id,changed?'CORRECTION_APPROVED':'CORRECTION_RETURNED',actor,{note:input.note,correction:record.proposal});
     return getCase(t,record.id);
   });res.json(result);
 });
 app.get('/api/batches/:id/report',async(req,res)=>{
   const batch=(await db.query('SELECT id FROM batches WHERE id=$1',[req.params.id])).rows[0];if(!batch)throw new HttpError(404,'Batch not found');
   const rows=(await db.query<CaseRow>('SELECT * FROM cases WHERE batch_id=$1 ORDER BY employee_id',[req.params.id])).rows;
   const report=rows.map(r=>{const received=r.actual.reduce((n,a)=>n+total(a),0);const reconciled=r.status==='matched'||r.status==='resolved';
     return {employeeId:r.employee_id,planCode:r.plan_code,status:r.status,expectedUSD:r.expected?(total(r.expected)/100).toFixed(2):'',submittedUSD:(received/100).toFixed(2),reconciledUSD:reconciled?((r.discarded?0:r.proposal?total(r.proposal):received)/100).toFixed(2):'',excluded:r.discarded?'yes':'no',issues:r.issues.map(i=>i.code).join(';'),note:r.proposal_note??''}});
   res.type('text/csv');res.attachment('planbridge-reconciliation.csv');res.send(reportCSV(report));
 });
 app.use('/api',(_req,_res,next)=>next(new HttpError(404,'API endpoint not found.')));
 app.use(express.static(join(process.cwd(),'dist')));
 app.get('/{*path}',(_req,res)=>res.sendFile(join(process.cwd(),'dist','index.html')));
 app.use((err:unknown,_req:Request,res:Response,_next:NextFunction)=>{
   const status=err instanceof HttpError?err.status:err instanceof z.ZodError?400:500;
   const message=err instanceof HttpError?err.message:err instanceof z.ZodError?err.issues.map(i=>i.path.join('.')+': '+i.message).join('; '):'Unexpected server error.';
   if(status===500)console.error(err);
   res.status(status).json({error:message});
 });
 return app;
}
