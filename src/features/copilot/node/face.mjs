// NODE expressive optical rig. Coordinates in the original 1254-unit portrait viewport.
// Pure geometry. No external data enters the returned SVG. All timing is linear at the API boundary.
export function face(state,t=1) {
 const c=n=>Math.max(0,Math.min(1,n)), fmt=n=>Number(n.toFixed(3));
 const smooth=x=>c(x)**2*(3-2*c(x)), tween=(a,b)=>smooth((t-a)/(b-a)), lerp=(a,b,k)=>a+(b-a)*k;
 t=Number.isFinite(t)?c(t):0;
 let roll=0,lift=0;
 const go=(a,b)=>tween(a,b), pulse=(a,b,d,e)=>go(a,b)*(1-go(d,e));
 const eye=(x,y,w,h,r=1)=>{
  const u=Math.min(w,h)*.5, a=u*r, b=u;
  return '<path d="M'+[x-w/2+a,y-h/2].map(fmt).join(' ')+'h'+fmt(w-2*a)+'a'+fmt(a)+' '+fmt(a)+' 0 0 1 '+fmt(a)+' '+fmt(a)+'v'+fmt(h-a-b)+'a'+fmt(b)+' '+fmt(b)+' 0 0 1 '+fmt(-b)+' '+fmt(b)+'h'+fmt(-w+2*b)+'a'+fmt(b)+' '+fmt(b)+' 0 0 1 '+fmt(-b)+' '+fmt(-b)+'v'+fmt(-h+a+b)+'a'+fmt(a)+' '+fmt(a)+' 0 0 1 '+fmt(a)+' '+fmt(-a)+'Z"/>';
 };
 const st=(d,w)=>'<path d="'+d+'" stroke="#F7F8FB" stroke-width="'+fmt(w)+'" fill="none" stroke-linecap="round" stroke-linejoin="round"/>';
 const grow=(x,y,k,part)=>k<=0?'':'<g transform="translate('+x+' '+y+') scale('+fmt(k)+') translate('+(-x)+' '+(-y)+')">'+part+'</g>';
 const lids=(j,target,k,b=0)=>eye(lerp(j?767.6:483.4,target[0],k),lerp(684.6,target[1],k),lerp(j?78.8:79.3,target[2],k),lerp(164,target[3],k)*(1-b*.69),lerp(1,target[4]??1,k));
 const both=(l,r,k,blink=0)=>lids(0,l,k,blink)+lids(1,r,k,blink);
 const rest=()=>both([0,0,1,1],[0,0,1,1],0);
 const happy=(cx,cy,k,w,h,thick)=>{
  if(k<=0)return '';
  return st('M'+fmt(cx-w/2)+' '+fmt(cy)+' Q'+fmt(cx)+' '+fmt(cy-h*2*k)+' '+fmt(cx+w/2)+' '+fmt(cy),thick);
 };
 let a='';
 switch(state){
 case 'INPUT':{
   const k=go(0,.83), b=go(.14,.96), drop=pulse(.23,.76,.76,1)*7;
   a=both([510,779+drop,135,129,.34],[743,779+drop,135,129,.34],k,pulse(.02,.23,.23,.48)*.58);
   a+=grow(503,663,b,st('M458 649L548 676',33))+grow(750,663,b,st('M705 676L795 649',33));
   a+=grow(627,853,go(.47,1),st('M607 853H647',18));break;}
 case 'PROCESSING':{
   const k=pulse(.04,.44,.66,1),b=pulse(.18,.46,.63,.92);
   a=both([684,642,123,53],[837,622,79,158],k,pulse(0,.12,.12,.25)*.34);
   a+=grow(665,550,b,st('M613 580Q654 515 712 535',35))+grow(757,779,pulse(.24,.53,.64,.88),st('M723 786Q769 793 789 757',27));break;}
 case 'CLARIFY':{
   const k=go(.03,.68);
   roll=-8*go(.11,.8)-.65*pulse(.4,.77,.77,1);
   a=both([462,689,80,127],[744,680,148,252],k,pulse(.02,.16,.16,.37)*.52);
   a+=grow(754,518,go(.15,.69),st('M670 541Q751 452 836 539',34));
   a+=grow(587,822,go(.34,.91),'<circle cx="587" cy="822" r="26" fill="none" stroke="#F7F8FB" stroke-width="16"/>');break;}
 case 'ERROR':{
   const k=go(.06,.7),b=go(.26,.97);
   a=both([508,701,55,93],[743,701,55,93],k,pulse(.02,.18,.18,.41)*.85);
   a+=grow(492,582,b,st('M435 609Q500 596 550 556',40))+grow(760,582,b,st('M703 556Q753 597 817 609',40));
   a+=grow(624,809,go(.42,1),st('M568 813C603 781 628 840 677 806',26));break;}

 case 'REVIEW':{
   const k=go(.01,1);a=both([472,681,228,73],[780,681,228,73],k,pulse(0,.27,.27,.53)*.44);break;}
 case 'SUGGEST':
 case 'CONFIRMED':{
   const ok=state==='CONFIRMED', k=ok?pulse(.025,.41,.65,1):go(.075,.73);
   const s=ok?pulse(.09,.39,.68,.97):go(.17,.68);
   const eyelid=(j,cx,cy,width,height,stroke)=>{
    const blend=.38;
    if(k<blend)return lids(j,[cx,cy,84,46],k/blend);
    let u=(k-blend)/(1-blend);
    return happy(cx,cy,u,lerp(38,width,u),height,lerp(46,stroke,u));
   };
   a=eyelid(0,480,676,ok?176:145,ok?81:60,ok?53:43);
   if(ok){
     lift=-28*pulse(.09,.39,.46,.84);
     a+=eyelid(1,770,676,172,81,53);
     a+=grow(626,797,s,'<path d="M520 739H730Q745 739 742 754C729 816 685 865 625 865C563 865 518 816 507 754Q505 739 520 739Z"/>');
   }else{
     a+=lids(1,[757,660,106,195],k);
     a+=grow(760,520,go(.13,.61),st('M707 533Q754 489 812 524',23));
     a+=grow(620,805,s,st('M532 803C571 848 674 843 714 785',34));
   }break;}
 default: a=rest();break;
 }
 return {roll:fmt(roll),lift:fmt(lift),features:'<g fill="#F7F8FB">'+a+'</g>'};
}

