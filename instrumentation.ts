export async function register(){
if(process.env.NEXT_RUNTIME==="nodejs"&&process.env.NEXT_PHASE!=="phase-production-build"){
 const {dispatch}=await import("./lib/dispatch");
 let running=false;
 const tick=async()=>{if(running)return;running=true;try{await dispatch()}catch{console.warn("Reminder queue unavailable. Will retry.")}finally{running=false}};
 setInterval(tick,60000).unref();
}
}
