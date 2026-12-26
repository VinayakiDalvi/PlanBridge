import Papa from 'papaparse';
import { contributionSchema, type Contribution, PERIOD } from '../shared/domain.js';
const required=['employeeId','planCode','period','preTax','roth','employer'];
function parseCents(s:string):number{
  const value=s.trim();
  if(!/^-?\d{1,7}(?:\.\d{1,2})?$/.test(value))throw new Error('Expected an amount with at most two decimal places (no currency symbol).');
  const [whole,decimal='']=value.replace(/^-/,'').split('.');
  return (value.startsWith('-')?-1:1)*(Number(whole)*100+Number(decimal.padEnd(2,'0')));
}
export function parseCSV(csv:string):Contribution[]{
  const parsed=Papa.parse<Record<string,string>>(csv,{header:true,skipEmptyLines:'greedy',transformHeader:h=>h.trim()});
  if(parsed.errors.length)throw new Error('CSV: '+parsed.errors[0].message);
  const fields=parsed.meta.fields??[];
  if(fields.length!==required.length||required.some(h=>!fields.includes(h)))throw new Error('CSV must contain exactly: '+required.join(', '));
  if(parsed.data.length>20_000)throw new Error('Maximum 20,000 rows per batch.');
  return parsed.data.map((r,i)=>{
    try{return contributionSchema.parse({employeeId:r.employeeId,planCode:r.planCode,period:r.period,preTax:parseCents(r.preTax),roth:parseCents(r.roth),employer:parseCents(r.employer)});}
    catch(e){throw new Error('CSV row '+(i+2)+': '+(e instanceof Error?e.message:'Invalid record'));}
  });
}
export function sampleCSV(rows:Contribution[]):string{return Papa.unparse(rows.map(r=>({...r,preTax:(r.preTax/100).toFixed(2),roth:(r.roth/100).toFixed(2),employer:(r.employer/100).toFixed(2)})),{columns:required});}
export function reportCSV(rows:Record<string,unknown>[]):string{return Papa.unparse(rows,{escapeFormulae:true});}
export const SAMPLE_PERIOD=PERIOD;
