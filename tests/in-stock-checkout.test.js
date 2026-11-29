import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
process.env.VERCEL='1';process.env.MEDIA_DRIVER='s3';process.env.S3_MEDIA_BUCKET='test-bucket';process.env.AWS_REGION='us-east-1';process.env.AWS_ACCESS_KEY_ID='test';process.env.AWS_SECRET_ACCESS_KEY='test';
const {default:sharp}=await import('sharp');const {default:pool}=await import('../src/helper/db_helper.js');const {getS3MediaClient}=await import('../src/services/s3-media.service.js');const svc=await import('../src/services/in-stock-checkout.service.js');
const image=await sharp({create:{width:2,height:2,channels:3,background:'white'}}).png().toBuffer();
const item={cart_item_id:1,product_variant_id:2,product_id:3,quantity:2,price:50,fulfillment_type:'in_stock',stock_quantity:5,variant_is_active:1,product_is_active:1,category_is_active:1,product_name:'Test',product_slug:'test',category_name:'Test',color:'Black',size:'M',sku:'TEST'};
let draft=null,stock=5,expired=false,uploaded=false,created=0,submitted=false,cartQuantity=2;
const c={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},execute:async(sql,args=[])=>{
 if(sql.startsWith('SELECT id, items_snapshot FROM in_stock_payment_drafts'))return [draft&&draft.status==='pending'&&expired?[draft]:[]];
 if(sql.includes('stock_quantity = stock_quantity +')||sql.includes('stock_quantity=stock_quantity+')){stock+=Number(args[0]);return [{affectedRows:1}];}
 if(sql.includes("SET status = 'expired'")){draft.status='expired';draft.active_user_id=null;return [{affectedRows:1}];}
 if(sql.includes('SELECT is_active FROM users'))return [[{is_active:1}]];
 if(sql.includes('FROM in_stock_payment_drafts WHERE active_user_id'))return [draft?.status==='pending'?[{...draft,seconds_remaining:3600}]:[]];
 if(sql.includes('FROM preorder_checkout_drafts'))return [[]];
 if(sql.includes('FROM carts')&&sql.includes('FOR UPDATE'))return [[{id:7,user_id:1,status:'active'}]];
 if(sql.includes('FROM cart_items')&&sql.includes('FOR UPDATE'))return [[{...item,stock_quantity:stock}]];
 if(sql.includes('stock_quantity = stock_quantity -')){if(stock<args[0])return [{affectedRows:0}];stock-=Number(args[0]);return [{affectedRows:1}];}
 if(sql.startsWith('INSERT INTO in_stock_payment_drafts')){draft={id:args[0],user_id:args[1],cart_id:args[3],checkout_data:args[4],items_snapshot:args[5],total_amount:args[6],status:'pending',is_unexpired:1};return [{affectedRows:1}];}
 if(sql.startsWith('SELECT *, (expires_at > UTC_TIMESTAMP())'))return [draft&&args[0]===draft.id&&args[1]===1?[{...draft,is_unexpired:expired?0:1}]:[]];
 if(sql.startsWith('UPDATE in_stock_payment_drafts SET staging_key')){draft.staging_key=args[0];draft.content_type=args[1];return [{affectedRows:1}];}
 if(sql.includes('INSERT INTO orders')){created++;return [{insertId:40}];}
 if(sql.includes('INSERT INTO order_items'))return [{insertId:41}];
 if(sql.includes('INSERT INTO payments'))return [{insertId:42}];
 if(sql.includes('UPDATE payments')&&sql.includes('transaction_reference')){submitted=true;assert.equal(args[0],'BANK-TEST');return [{affectedRows:1}];}
 if(sql.includes('UPDATE orders AS o'))return [{affectedRows:1}];
 if(sql.startsWith('DELETE FROM cart_items')){if(cartQuantity<=args[2])cartQuantity=0;return [{affectedRows:1}];}
 if(sql.startsWith('UPDATE cart_items SET quantity')){if(cartQuantity>args[3])cartQuantity-=args[0];return [{affectedRows:1}];}
 if(sql.startsWith("UPDATE in_stock_payment_drafts SET status='completed'")){draft.status='completed';draft.order_id=args[0];return [{affectedRows:1}];}
 if(sql.startsWith("UPDATE in_stock_payment_drafts SET status='cancelled'")){draft.status='cancelled';return [{affectedRows:1}];}
 if(sql.startsWith('SELECT id,order_number,fulfillment_type'))return [[{id:40,order_number:'TEST',fulfillment_type:'in_stock',total_amount:100,deposit_amount:0}]];
 throw Error('Unexpected SQL: '+sql);
}};pool.getConnection=async()=>c;
const s3=getS3MediaClient();s3.send=async(cmd)=>{if(cmd.constructor.name==='HeadObjectCommand'){if(!uploaded)throw Error('No upload');return {ContentLength:image.length,ContentType:'image/png',VersionId:'v1'};}if(cmd.constructor.name==='GetObjectCommand')return {ContentLength:image.length,ContentType:'image/png',Body:Readable.from([image])};if(cmd.constructor.name==='CopyObjectCommand')return {};throw Error('Unexpected S3 command');};
const input={recipientName:'Test',recipientPhone:'123',inStockDelivery:{deliveryMethod:'pickup',paymentMethod:'bank_transfer'}};

test('pay now reserves stock for one hour before an order exists',async()=>{const r=await svc.prepareInStockPaymentDraft(1,input);assert.equal(r.code,201);assert.equal(r.data.total_amount,100);assert.equal(stock,3);assert.equal(created,0);assert.equal((await svc.prepareInStockPaymentDraft(1,input)).data.id,r.data.id);assert.equal(stock,3);});
test('receipt is required and successful submission creates one order without a second stock reduction',async()=>{assert.equal((await svc.completeInStockPaymentDraft(1,draft.id,'BANK-TEST')).code,400);assert.equal(created,0);assert.equal((await svc.prepareInStockProofUpload(1,draft.id,'image/png')).code,200);uploaded=true;const r=await svc.completeInStockPaymentDraft(1,draft.id,'BANK-TEST');assert.equal(r.code,201);assert.equal(created,1);assert.equal(stock,3);assert.equal(submitted,true);assert.equal(cartQuantity,0);assert.equal((await svc.completeInStockPaymentDraft(1,draft.id,'BANK-TEST')).code,200);assert.equal(created,1);});
test('expired holds release stock and cannot create an order',async()=>{draft=null;stock=5;expired=false;uploaded=false;assert.equal((await svc.prepareInStockPaymentDraft(1,input)).code,201);assert.equal(stock,3);expired=true;const cResult=await svc.getPendingInStockPaymentDraft(1);assert.equal(cResult.data,null);assert.equal(stock,5);const before=created;assert.equal((await svc.completeInStockPaymentDraft(1,draft.id,'BANK-TEST')).code,409);assert.equal(stock,5);assert.equal(created,before);});
test('unpaid holds can be cancelled and return stock once',async()=>{draft=null;stock=5;expired=false;assert.equal((await svc.prepareInStockPaymentDraft(1,input)).code,201);assert.equal((await svc.cancelInStockPaymentDraft(1,draft.id,false)).code,400);assert.equal((await svc.cancelInStockPaymentDraft(1,draft.id,true)).code,200);assert.equal(stock,5);assert.equal((await svc.cancelInStockPaymentDraft(1,draft.id,true)).code,409);assert.equal(stock,5);});
test.after(async()=>pool.end());
