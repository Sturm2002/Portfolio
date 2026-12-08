import {tenantUuid} from './workspace.js';
export type OverviewDomain='purchasing'|'sales';
export const CSV_MAX_BYTES=2*1024*1024;
// Prefix the entire original text, never normalize a business identifier.
export function csvText(value:string){return /^[\s\u0000-\u001f]*[=+\-@]/u.test(value)||/^[\s\u0000-\u001f]*[\t\r\n]/u.test(value)?"'"+value:value;}
const text=(v:unknown)=>{if(typeof v!=='string'||v.length>4096)throw Error('Invalid CSV text');return csvText(v);};
const quantity=(v:unknown,nullable=false)=>{if(nullable&&v===null)return '';if(typeof v!=='string'||! /^(0|[1-9][0-9]{0,35})(\.[0-9]{1,6})?$/.test(v))throw Error('Invalid exact quantity');return v;};
const uuid=(v:unknown)=>{if(typeof v!=='string'||!tenantUuid.test(v))throw Error('Invalid UUID');return v;};
const quote=(v:string)=>'"'+v.replaceAll('"','""')+'"';
export function overviewCsv(data:any,domain:OverviewDomain,limit:number){
 if(!Number.isInteger(limit)||limit<1||limit>50||!Array.isArray(data?.items)||data.items.length>limit)throw Error('Invalid page');
 const header=['Vorgang_UUID','Vorgang_Nummer','Status',domain==='purchasing'?'Kaeufer_Snapshot':'Aussteller_Snapshot',domain==='purchasing'?'Lieferant_Snapshot':'Kunde_Snapshot','Operativer_Stand','Position','Produkt_Nummer_Snapshot','Produkt_Name_Snapshot','Produkt_Art','Einheit','Bestellt',...(domain==='purchasing'?['Wareneingang_Netto','Service_Netto','Restmenge']:['Leistung_Netto','Intern_Freigegeben','Aktiv_Abrechnungsgebunden','Leistung_Fehlt','Freigabe_Fehlt','Vorbereitung_Fehlt'])];
 let output='\uFEFF'+header.map(quote).join(',')+'\r\n',bytes=Buffer.byteLength(output);
 for(const o of data.items){
  const id=uuid(o.id);if(!['DRAFT','CONFIRMED','CANCELLED'].includes(o.status)||!Array.isArray(o.lines)||o.lines.length<1||o.lines.length>50)throw Error('Invalid order');
  const state=domain==='purchasing'?o.fulfillment:o.operational===true?'ACTIVE':o.operational===false?'INACTIVE':null;
  if(!['OPEN','COMPLETE','INACTIVE','ACTIVE'].includes(state))throw Error('Invalid operational state');
  const common=[id,text(domain==='purchasing'?o.purchase_number:o.order_number),o.status,text(domain==='purchasing'?o.buyer_snapshot?.name:o.issuer_snapshot?.name),text(domain==='purchasing'?o.supplier_snapshot?.display_name:o.customer_snapshot?.display_name),state];
  for(const l of o.lines){
   const kind=l.product_snapshot?.kind;if(!['goods','service'].includes(kind)||!Number.isInteger(l.position)||l.position<1||l.position>50)throw Error('Invalid line');
   const quantities=domain==='purchasing'?['received_net','service_net','remaining']:['performed_net','approved_current','bound_active','pending_performance','pending_approval','pending_preparation'];
   if(domain==='sales'&&kind==='goods'&&quantities.some(k=>l[k]!==null))throw Error('Invalid goods projection');
   const row=[...common,String(l.position),text(l.product_snapshot.product_number),text(l.product_snapshot.name),kind,text(l.unit),quantity(l.ordered),...quantities.map(k=>quantity(l[k],domain==='sales'&&kind==='goods'))].map(quote).join(',')+'\r\n';
   bytes+=Buffer.byteLength(row);if(bytes>CSV_MAX_BYTES)throw Error('CSV too large');output+=row;
  }
 }
 return output;
}
export async function boundedOverviewJson(response:Response){
 const declared=response.headers.get('content-length');if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>CSV_MAX_BYTES)){await response.body?.cancel();throw Error('Upstream too large');}
 if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')) {await response.body?.cancel();throw Error('Invalid upstream type');}
 const reader=response.body?.getReader();if(!reader)throw Error('Missing body');const chunks:Uint8Array[]=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>CSV_MAX_BYTES){await reader.cancel();throw Error('Upstream too large');}chunks.push(value);}}finally{reader.releaseLock();}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
}
export function sendOverviewCsv(res:any,csv:string,domain:OverviewDomain){res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition','attachment; filename="'+(domain==='purchasing'?'einkauf':'vertrieb')+'-uebersicht.csv"');res.setHeader('Content-Length',Buffer.byteLength(csv));res.end(csv);}
