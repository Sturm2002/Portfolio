import type {Server} from 'node:http';
export const SHUTDOWN_GRACE_MS=10000,SHUTDOWN_CLEANUP_MS=2000;
type Outcome='clean'|'forced';
interface Options {graceMs?:number;cleanupMs?:number;cleanup?:()=>Promise<unknown>}
const lifecycles=new WeakMap<Server,ReturnType<typeof createShutdown>>();
function createShutdown(server:Server,options:Options){
 let draining=false,pending:Promise<Outcome>|undefined;
 server.on('request',(_req,res)=>{res.on('finish',()=>{if(draining)setImmediate(()=>server.closeIdleConnections());});});
 function force(){draining=true;server.closeAllConnections();}
 function stop():Promise<Outcome>{
  if(pending)return pending;
  draining=true;
  pending=(async()=>{
   let forced=false;
   await new Promise<void>(resolve=>{
    const timer=setTimeout(()=>{forced=true;force();resolve();},options.graceMs??SHUTDOWN_GRACE_MS);
    server.close(()=>{clearTimeout(timer);resolve();});server.closeIdleConnections();
   });
   await new Promise<void>(resolve=>{
    const timer=setTimeout(()=>{forced=true;resolve();},options.cleanupMs??SHUTDOWN_CLEANUP_MS);
    Promise.resolve().then(()=>options.cleanup?.()).catch(()=>{forced=true;}).finally(()=>{clearTimeout(timer);resolve();});
   });
   return forced?'forced':'clean';
  })();return pending;
 }
 return {get draining(){return draining;},stop,force};
}
export function shutdownFor(server:Server,options:Options={}){
 let value=lifecycles.get(server);if(!value){value=createShutdown(server,options);lifecycles.set(server,value);}return value;
}
// Only executable entrypoints install process handlers; importing factories never exits tests.
export function installShutdownSignals(server:Server){
 const lifecycle=shutdownFor(server);let signalled=false;
 const handle=()=>{
  if(signalled){lifecycle.force();process.exit(1);}
  signalled=true;
  void lifecycle.stop().then(outcome=>{if(outcome==='forced')process.exit(1);process.exitCode=0;});
 };
 process.on('SIGTERM',handle);process.on('SIGINT',handle);
 return ()=>{process.off('SIGTERM',handle);process.off('SIGINT',handle);};
}
