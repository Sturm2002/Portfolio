export interface ModuleRef {id:string;version:string}
export interface Capability extends ModuleRef {dependencies:ModuleRef[]}
export const catalog:readonly Capability[] = [
 {id:'core',version:'1.0.0',dependencies:[]},
 {id:'legal_entities',version:'1.0.0',dependencies:[{id:'core',version:'1.0.0'}]},
 {id:'business_partners',version:'1.0.0',dependencies:[{id:'core',version:'1.0.0'}]},
 {id:'products',version:'1.0.0',dependencies:[{id:'core',version:'1.0.0'}]},
 {id:'purchasing_orders',version:'1.0.0',dependencies:['core','legal_entities','business_partners','products'].map(id=>({id,version:'1.0.0'}))},
 {id:'purchase_services',version:'1.0.0',dependencies:[{id:'purchasing_orders',version:'1.0.0'}]},
 {id:'purchase_receipts',version:'1.0.0',dependencies:[{id:'purchasing_orders',version:'1.0.0'}]},
 {id:'sales_quotes',version:'1.0.0',dependencies:['core','legal_entities','business_partners','products'].map(id=>({id,version:'1.0.0'}))},
 {id:'sales_orders',version:'1.0.0',dependencies:[{id:'sales_quotes',version:'1.0.0'}]},
 {id:'billing_drafts',version:'1.0.0',dependencies:[{id:'service_approval',version:'1.0.0'}]},
 {id:'service_approval',version:'1.0.0',dependencies:[{id:'service_performance',version:'1.0.0'}]},
 {id:'service_performance',version:'1.0.0',dependencies:[{id:'sales_orders',version:'1.0.0'}]},
];
for(const c of catalog){for(const d of c.dependencies)Object.freeze(d);Object.freeze(c.dependencies);Object.freeze(c);}Object.freeze(catalog);
export function resolveModules(selected:ModuleRef[], source:readonly Capability[]=catalog):ModuleRef[] {
 const ids=new Set(selected.map(m=>m.id));
 if(!ids.has('core') || ids.size!==selected.length) throw new Error('core required; duplicate modules forbidden');
 for(const m of selected) {
  const item=source.find(c=>c.id===m.id && c.version===m.version);
  if(!item) throw new Error('Unknown module/version');
  if(item.dependencies.some(d=>!selected.some(s=>s.id===d.id && s.version===d.version))) throw new Error('Missing dependency');
 }
 const visiting=new Set<string>(),done=new Set<string>(),result:ModuleRef[]=[];
 function visit(m:ModuleRef) {
  if(visiting.has(m.id)) throw new Error('Dependency cycle');
  if(done.has(m.id)) return;
  visiting.add(m.id);
  const item=source.find(c=>c.id===m.id && c.version===m.version)!;
  for(const d of [...item.dependencies].sort((a,b)=>a.id.localeCompare(b.id))) visit(d);
  visiting.delete(m.id);done.add(m.id);result.push({id:m.id,version:m.version});
 }
 for(const m of [...selected].sort((a,b)=>a.id.localeCompare(b.id))) visit(m);
 return result;
}
