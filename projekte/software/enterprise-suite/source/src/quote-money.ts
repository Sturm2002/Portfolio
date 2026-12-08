// Deliberately bounded currency support, not a global ISO or exchange-rate service.
export const quoteCurrencies=Object.freeze(['EUR','USD'] as const);
export type QuoteLineInput={quantity:string;unit_price:string};
function scaled(value:unknown,scale:number,positive:boolean):bigint{
 if(typeof value!=='string'||!new RegExp(`^(0|[1-9][0-9]{0,8})(\\.[0-9]{1,${scale}})?$`).test(value))throw Error('Invalid decimal');
 const [whole,fraction='']=value.split('.');const result=BigInt(whole)*10n**BigInt(scale)+BigInt(fraction.padEnd(scale,'0'));
 if(positive&&result===0n)throw Error('Positive quantity required');return result;
}
function canonical(value:string){return value.includes('.')?value.replace(/0+$/,'').replace(/\.$/,''):value;}
function money(minor:bigint){return (minor/100n).toString()+'.'+(minor%100n).toString().padStart(2,'0');}
export function calculateQuote(currency:unknown,input:QuoteLineInput[]){
 if(!quoteCurrencies.includes(currency as 'EUR'|'USD')||!Array.isArray(input)||input.length<1||input.length>50)throw Error('Invalid currency or lines');
 let total=0n;const lines=input.map(l=>{if(!l||typeof l!=='object'||Array.isArray(l)||Object.keys(l).some(k=>!['quantity','unit_price'].includes(k)))throw Error('Invalid line');const quantity=scaled(l.quantity,6,true),price=scaled(l.unit_price,4,false);const minor=(quantity*price+50000000n)/100000000n;total+=minor;return {quantity:canonical(l.quantity),unit_price:canonical(l.unit_price),line_total:money(minor)};});
 return {lines,total_net:money(total),calculation_version:'line-half-up-v1'};
}
