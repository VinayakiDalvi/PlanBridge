import { z } from 'zod';

export const TAX_YEAR = 2026;
export const DEFERRAL_LIMIT = 2_450_000;
export const ANNUAL_ADDITIONS_LIMIT = 7_200_000;
export const PERIOD = '2026-11';
export const periodSchema = z.literal(PERIOD);
export const amount = z.number().int().min(-100_000_000).max(100_000_000);
export const contributionSchema = z.object({
  employeeId: z.string().trim().min(1).max(40),
  planCode: z.string().trim().min(1).max(40),
  period: periodSchema,
  preTax: amount, roth: amount, employer: amount
});
export type Contribution = z.infer<typeof contributionSchema>;
export type Plan = { code:string; name:string; institution:string; type:'403(b)'; matchCapBps:number; matchRateBps:number; rothAllowed:boolean };
export type Participant = { id:string; name:string; planCode:string; monthlyComp:number; annualComp:number; preTaxBps:number; rothBps:number; ytdDeferral:number; ytdAdditions:number; eligible:boolean };
export type Issue = { code:string; message:string; queue:'Payroll'|'Plan administration'; severity:'high'|'medium' };
export type Status = 'matched'|'open'|'submitted'|'resolved';
export const PLANS: Plan[] = [
  {code:'NVU-403B',name:'North Valley University',institution:'North Valley University (fictional)',type:'403(b)',matchCapBps:500,matchRateBps:10000,rothAllowed:true},
  {code:'LCC-403B',name:'Lakeview Community College',institution:'Lakeview Community College (fictional)',type:'403(b)',matchCapBps:600,matchRateBps:5000,rothAllowed:true},
  {code:'EAR-403B',name:'East Arbor Research Institute',institution:'East Arbor Research Institute (fictional)',type:'403(b)',matchCapBps:400,matchRateBps:10000,rothAllowed:false}
];
const roundBps=(cents:number,bps:number)=>Math.round(cents*bps/10_000);
export const total=(r:Pick<Contribution,'preTax'|'roth'|'employer'>)=>r.preTax+r.roth+r.employer;
export function expected(p:Participant, plan:Plan):Contribution {
  if(!p.eligible) return {employeeId:p.id,planCode:p.planCode,period:PERIOD,preTax:0,roth:0,employer:0};
  const additionsRemaining=Math.max(0,Math.min(ANNUAL_ADDITIONS_LIMIT,p.annualComp)-p.ytdAdditions);
  const employeeRemaining=Math.max(0,Math.min(DEFERRAL_LIMIT-p.ytdDeferral,additionsRemaining));
  const preTax=Math.min(roundBps(p.monthlyComp,p.preTaxBps),employeeRemaining);
  const roth=plan.rothAllowed?Math.min(roundBps(p.monthlyComp,p.rothBps),employeeRemaining-preTax):0;
  const match=roundBps(Math.min(preTax+roth,roundBps(p.monthlyComp,plan.matchCapBps)),plan.matchRateBps);
  const employer=Math.max(0,Math.min(match,additionsRemaining-preTax-roth));
  return {employeeId:p.id,planCode:p.planCode,period:PERIOD,preTax,roth,employer};
}
export function validate(p:Participant|undefined, plan:Plan|undefined, actual:Contribution[]):Issue[]{
  const issues:Issue[]=[];
  const add=(code:string,message:string,queue:Issue['queue']='Payroll',severity:Issue['severity']='high')=>issues.push({code,message,queue,severity});
  if(!p||!plan){add('UNKNOWN_PARTICIPANT','No participant in the enrollment roster matches this employee ID.','Plan administration');return issues;}
  const exp=expected(p,plan);
  if(!actual.length){if(total(exp)>0)add('MISSING_CONTRIBUTION','No contribution record received for an enrolled participant.');return issues;}
  if(actual.length>1)add('DUPLICATE_RECORD','Multiple records received for the same employee and period.');
  if(actual.some(r=>r.planCode!==p.planCode))add('PLAN_MISMATCH','Submitted plan does not match the enrollment roster.','Plan administration');
  if(actual.some(r=>r.preTax<0||r.roth<0||r.employer<0))add('NEGATIVE_AMOUNT','Negative values require a separate adjustment process.');
  if(!p.eligible&&actual.some(r=>total(r)!==0))add('INELIGIBLE_CONTRIBUTION','Contribution received for an inactive or ineligible participant.','Plan administration');
  if(!plan.rothAllowed&&actual.some(r=>r.roth!==0))add('ROTH_NOT_ALLOWED','The fictional plan does not offer designated Roth contributions.','Plan administration');
  const sum=actual.reduce((a,r)=>({preTax:a.preTax+r.preTax,roth:a.roth+r.roth,employer:a.employer+r.employer}),{preTax:0,roth:0,employer:0});
  if(p.ytdDeferral+sum.preTax+sum.roth>DEFERRAL_LIMIT)add('DEFERRAL_LIMIT','Combined pre-tax and Roth deferrals exceed the modeled 2026 base limit.');
  if(p.ytdAdditions+total(sum)>Math.min(ANNUAL_ADDITIONS_LIMIT,p.annualComp))add('ANNUAL_ADDITIONS_LIMIT','Total annual additions exceed the modeled dollar or compensation limit.');
  if(sum.preTax!==exp.preTax||sum.roth!==exp.roth)add('ELECTION_MISMATCH','Employee pre-tax/Roth amounts differ from the expected payroll election.','Payroll','medium');
  if(sum.employer!==exp.employer)add('MATCH_MISMATCH','Employer contribution does not match the fictional plan formula.','Payroll','medium');
  return issues;
}
export function makeRoster():Participant[]{
  return Array.from({length:100},(_,i)=>{
    const plan=PLANS[i%PLANS.length]; 
    return {id:'E'+String(i+1).padStart(4,'0'),name:'Participant '+String(i+1).padStart(3,'0'),planCode:plan.code,monthlyComp:450_000+(i%13)*37_500,annualComp:(450_000+(i%13)*37_500)*12,
      preTaxBps:400+(i%5)*100,rothBps:plan.rothAllowed?(i%3===0?200:0):0,
      ytdDeferral:i>=94?2_440_000:400_000+(i%20)*50_000,
      ytdAdditions:i>=94?3_010_000:700_000+(i%20)*60_000,eligible:true};
  });
}
export function makeSample(roster=makeRoster()):Contribution[]{
  return roster.flatMap((p,i)=>{
    const plan=PLANS.find(x=>x.code===p.planCode)!;const row=expected(p,plan);
    if(i>=70&&i<76)return [];
    if(i>=76&&i<82)return [{...row,preTax:row.preTax+11_000}];
    if(i>=82&&i<88)return [row,{...row}];
    if(i>=88&&i<94)return [{...row,planCode:PLANS[(i+1)%3].code}];
    if(i>=94)return [{...row,preTax:row.preTax+50_000}];
    return [row];
  });
}
export const cents=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
