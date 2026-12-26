import {describe,it,expect} from 'vitest';
import {expected,validate,makeRoster,makeSample,PLANS,DEFERRAL_LIMIT,total} from '../shared/domain';
import {parseCSV,sampleCSV} from '../server/csv';
describe('modeled 403(b) payroll rules',()=>{
 const roster=makeRoster();
 it('seeds 100 expected participants and exactly 30 discrepant cases',()=>{
  const rows=makeSample(roster);
  const counts=roster.map(p=>validate(p,PLANS.find(x=>x.code===p.planCode),rows.filter(r=>r.employeeId===p.id)).length);
  expect(counts.filter(Boolean)).toHaveLength(30);expect(counts.filter(n=>!n)).toHaveLength(70);
 });
 it('uses rate and cap to compute employer match in cents',()=>{
  const p={...roster[0],monthlyComp:500_000,preTaxBps:800,rothBps:0,ytdDeferral:0,ytdAdditions:0};
  expect(expected(p,PLANS[0])).toMatchObject({preTax:40_000,employer:25_000});
 });
 it('caps combined pre-tax and Roth elections at remaining deferral limit',()=>{
  const p={...roster[0],monthlyComp:500_000,preTaxBps:400,rothBps:300,ytdDeferral:DEFERRAL_LIMIT-5_000,ytdAdditions:3_000_000};
  const r=expected(p,PLANS[0]);expect(r.preTax+r.roth).toBe(5_000);
  expect(validate(p,PLANS[0],[{...r,roth:5_001}]).map(i=>i.code)).toContain('DEFERRAL_LIMIT');
 });
 it('uses compensation as annual additions ceiling',()=>{
  const p={...roster[0],annualComp:1_000_000,ytdAdditions:999_500,ytdDeferral:0};
  expect(total(expected(p,PLANS[0]))).toBe(500);
 });
 it('does not flag missing contributions for non-contributing participants',()=>{
  const p={...roster[0],preTaxBps:0,rothBps:0};expect(validate(p,PLANS[0],[])).toEqual([]);
 });
 it('detects duplicates, wrong plan, negative, unknown and Roth restrictions',()=>{
  const p=roster[0],r=expected(p,PLANS[0]);
  expect(validate(p,PLANS[0],[r,r]).map(i=>i.code)).toContain('DUPLICATE_RECORD');
  expect(validate(p,PLANS[0],[{...r,planCode:'WRONG'}]).map(i=>i.code)).toContain('PLAN_MISMATCH');
  expect(validate(p,PLANS[0],[{...r,preTax:-1}]).map(i=>i.code)).toContain('NEGATIVE_AMOUNT');
  expect(validate(undefined,undefined,[r]).map(i=>i.code)).toContain('UNKNOWN_PARTICIPANT');
  const p3=roster[2];
  expect(validate(p3,PLANS[2],[{...expected(p3,PLANS[2]),roth:1}]).map(i=>i.code)).toContain('ROTH_NOT_ALLOWED');
 });
 it('round trips cents and rejects malformed decimal amounts or wrong period',()=>{
  const sample=makeSample();expect(parseCSV(sampleCSV(sample))).toEqual(sample);
  expect(()=>parseCSV('employeeId,planCode,period,preTax,roth,employer\nE1,NVU-403B,2026-11,12.345,0,0')).toThrow('row 2');
  expect(()=>parseCSV('employeeId,planCode,period,preTax,roth,employer\nE1,NVU-403B,2026-12,12,0,0')).toThrow('row 2');
 });
});
