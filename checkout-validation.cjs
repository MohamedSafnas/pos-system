// Validate monetary inputs in integer cents before any checkout mutation.
function cents(value,label,defaultValue){
 if(value===undefined||value===null||value===''){if(defaultValue!==undefined)return defaultValue;throw Error(`${label} required`);}
 if(typeof value!=='number'&&typeof value!=='string')throw Error(`Invalid ${label}`);
 if(typeof value==='string'&&(value.length>64||!/^\d+(?:\.\d+)?$/.test(value)))throw Error(`Invalid ${label}`);
 const n=Number(value),scaled=n*100,rounded=Math.round(scaled);
 if(!Number.isFinite(n)||n<0||!Number.isSafeInteger(rounded)||rounded>100000000000||Math.abs(scaled-rounded)>0.00001)throw Error(`Invalid ${label}`);
 return rounded;
}
function validateCheckoutAmounts(body){
 const {items}=body;
 if(!Array.isArray(items)||items.length<1||items.length>500)throw Error('Checkout requires 1–500 lines.');
 let gross=0,linesDiscount=0;
 for(const item of items){
  if(!item||typeof item!=='object'||Array.isArray(item))throw Error('Invalid checkout item');
  const qty=Number(item.qty??1);if(!Number.isSafeInteger(qty)||qty<1||qty>2147483647)throw Error('Invalid checkout quantity.');
  const unit=cents(item.price,'unit price');const lineDiscount=cents(item.itemDiscount??item.item_discount,'item discount',0);const line=unit*qty;
  if(!Number.isSafeInteger(line)||line>100000000000||lineDiscount>unit)throw Error('Invalid line discount or total');
  for(const [value,expected,label] of [[item.lineSubtotal??item.line_subtotal,line,'line subtotal'],[item.lineTotal??item.line_total,line-lineDiscount,'line total']])if(value!==undefined&&value!==null&&cents(value,label)!==expected)throw Error(`Inconsistent ${label}`);
  gross+=line;linesDiscount+=lineDiscount;
 }
 if(gross>100000000000||cents(body.subtotal,'subtotal')!==gross)throw Error('Inconsistent subtotal');
 const discount=cents(body.discount,'discount',0);const points=cents(body.pointsToRedeem,'points',0);
 if(points%100!==0||discount+linesDiscount+points>gross)throw Error('Invalid discounts or points');
 const total=gross-linesDiscount-discount-points;if(cents(body.total,'bill total')!==total)throw Error('Inconsistent bill total');
 const credit=cents(body.storeCreditUsed,'store credit',0);if(credit>total)throw Error('Store credit exceeds bill total');
 const paid=cents(body.paidAmount,'paid amount',total-credit);if(paid>total-credit)throw Error('Payment exceeds payable amount');
 cents(body.oldDuePayment,'old due payment',0);
 if(body.paymentMethod&&!['Cash','Card','Transfer','Due'].includes(body.paymentMethod))throw Error('Invalid payment method');
 if(body.offlineRef!=null&&(typeof body.offlineRef!=='string'||body.offlineRef.length>200||!body.offlineRef.trim()))throw Error('Invalid offline reference');
 return {gross,total,discount,linesDiscount,points,credit,paid,oldDue:cents(body.oldDuePayment,"old due payment",0)};
}
function validateCheckoutPermissions(role,amounts){
 if(role==='cashier'&&(amounts.discount||amounts.linesDiscount||amounts.points||amounts.credit||amounts.oldDue||amounts.paid!==amounts.total))throw Error('Administrator account required for discounts, credit, points, due or other financial adjustments.');
}
module.exports={cents,validateCheckoutAmounts,validateCheckoutPermissions};
