import Stripe from "stripe";
import {pool} from "../../../lib/db";
export async function POST(req:Request){
 const key=process.env.STRIPE_SECRET_KEY, signing=process.env.STRIPE_WEBHOOK_SECRET;
 if((!key?.startsWith("sk_test_")&&!key?.startsWith("sk_live_"))||!signing)return new Response(null,{status:503});
 let event:Stripe.Event;
 try{
 event=new Stripe(key).webhooks.constructEvent(await req.text(),req.headers.get("stripe-signature")||"",signing);
 }catch{return new Response(null,{status:400})}
 const obj=event.data.object as unknown as {id:string;client_reference_id?:string;metadata?:{order?:string};parent?:{subscription_details?:{metadata?:{order?:string}}};currency?:string;amount_total?:number;payment_status?:string;ended_at?:number;lines?:{data:{period:{end:number}}[]}};
 const checkout=["checkout.session.completed","checkout.session.async_payment_succeeded"].includes(event.type);
 const oid=obj.client_reference_id||obj.parent?.subscription_details?.metadata?.order||obj.metadata?.order;
 if(!oid||(!checkout&&!["invoice.paid","invoice.payment_failed","customer.subscription.deleted"].includes(event.type)))return Response.json({ignored:true});
 const db=await pool.connect();
 try{
 await db.query("begin");
 const o=(await db.query("select * from fp2.orders where id=$1 for update",[oid])).rows[0];
 if(!o){await db.query("rollback");return Response.json({ignored:true})}
 const added=await db.query("insert into fp2.payment_events(event,kind,order_id,occurred) values($1,$2,$3,$4) on conflict do nothing",[event.id,event.type,oid,event.created]);
 if(added.rowCount){
 if(checkout){
 if(obj.payment_status==="paid"&&!o.paid){
 if(obj.currency!=="gbp"||obj.amount_total!==o.amount)throw Error();
 await db.query("select fp2.activate($1,$2,$3,null)",[oid,event.livemode?"Stripe":"Stripe test",obj.id]);
 }
 }else if(!(await db.query("select 1 from fp2.payment_events where order_id=$1 and occurred>$2 and kind not like 'checkout.%'",[oid,event.created])).rowCount){
 const until=event.type==="invoice.paid"?obj.lines?.data[0]?.period.end:obj.ended_at;
 await db.query("select fp2.billing_event($1,$2,to_timestamp($3))",[oid,event.type,until||null]);
 }
 }
 await db.query("commit");
 return Response.json({received:true});
 }catch{await db.query("rollback");return new Response(null,{status:500})}finally{db.release()}
}
