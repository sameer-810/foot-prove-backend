import {pool} from "./db";
import {staffMail} from "./mail";
export async function dispatch(){
const items=(await pool.query("select * from fp2.schedule_mail()")).rows;
for(const item of items){
try{
 await staffMail(item.email,item.body,item.job);
 await pool.query("select fp2.sent($1)",[item.id]);
}catch{console.warn("Notification failed. Retry scheduled.",item.id)}
}
}
export async function dispatchSafely(){
 try { await dispatch(); }
 catch { console.warn("Reminder queue unavailable. Will retry."); }
}
