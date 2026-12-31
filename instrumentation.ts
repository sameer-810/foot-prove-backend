export async function register(){
if(process.env.NEXT_RUNTIME==="nodejs"&&process.env.NEXT_PHASE!=="phase-production-build"){
 const {dispatch}=await import("./lib/dispatch");
 const {applyEnvAdmin}=await import("./lib/env-admin");
 // Retry each minute until the database answers, then stop.
 const admin=()=>applyEnvAdmin().catch(e=>{console.warn("Platform admin from settings not applied yet: "+(e instanceof Error?e.message:e));setTimeout(admin,60000).unref()});
 admin();
 let running=false;
 const tick=async()=>{if(running)return;running=true;try{await dispatch()}catch{console.warn("Reminder queue unavailable. Will retry.")}finally{running=false}};
 setInterval(tick,60000).unref();
}
}
