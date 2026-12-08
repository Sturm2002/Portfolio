import {BadRequestException} from '@nestjs/common';
export function scaled(s:string){const [w,f='']=s.split('.');return BigInt(w)*1000000n+BigInt(f.padEnd(6,'0'));}
export function decimal(n:bigint){return (n/1000000n).toString()+((n%1000000n)?'.'+(n%1000000n).toString().padStart(6,'0').replace(/0+$/,''):'');}
export function quantity(v:unknown){if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?$/.test(v)||scaled(v)===0n)throw new BadRequestException('Positive exact quantity required');return decimal(scaled(v));}
