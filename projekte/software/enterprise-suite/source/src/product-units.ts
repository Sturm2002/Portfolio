// Bounded initial unit catalog; these codes do not claim full UNECE coverage.
export const baseUnits=Object.freeze([
 Object.freeze({code:'EA' as const,label:'Stück'}),
 Object.freeze({code:'HUR' as const,label:'Stunde'}),
 Object.freeze({code:'DAY' as const,label:'Tag'}),
]);
export type BaseUnit=typeof baseUnits[number]['code'];
export type ProductKind='goods'|'service';
export function unitCompatible(kind:unknown,unit:unknown):boolean{
 return (kind==='goods'||kind==='service')&&baseUnits.some(u=>u.code===unit)&&(kind==='service'||unit==='EA');
}
