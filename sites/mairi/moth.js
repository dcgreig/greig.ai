'use strict';
(() => {
 const $ = id => document.getElementById(id), ns = 'http://www.w3.org/2000/svg';
 function node(tag,parent,attrs){const el=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);parent.append(el);return el;}
 function path(parent,d,stroke,width,opacity=1,fill='none'){return node('path',parent,{d,fill,stroke,'stroke-width':width,opacity,'stroke-linejoin':'round','stroke-linecap':'round'});}
 let seed=7165;const rnd=()=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
 const fore=$('foreCuts'),hind=$('hindCuts');
 // Each drypoint stroke bends towards the hinge; the longer ribs are reserved in two inks.
 for(let i=0;i<146;i++){const a=i/145;const x=36+a*337, y=57+220*Math.pow(a,.63)+6*Math.sin(a*30);path(fore,`M446 ${227+a*7} Q${337-a*55} ${181+a*84} ${x} ${y}`,i%4===0?'#f9df9a':'#122934',i%4===0?.85:.65,.28+rnd()*.24);}
 for(let i=0;i<123;i++){const a=i/122;const x=141+a*254,y=206+153*Math.sin(a*2.9)+36*Math.pow(a,4);path(hind,`M441 228 Q${337+a*27} ${227+a*59} ${x} ${y}`,i%3===0?'#f6c875':'#683d38',.8,.45);}
 for(const [x,y,cx,cy] of [[55,49,276,121],[66,98,284,154],[117,164,291,178],[183,217,291,196],[270,249,345,228],[331,251,387,242]]){const d=`M445 228Q${cx} ${cy} ${x} ${y}`;path(fore,d,'#192f38',2.8,.84);path(fore,d,'#d3bf86',.8,.88);}
 for(const [x,y] of [[168,245],[185,288],[215,320],[258,342],[300,416],[365,338]])path(hind,`M440 233Q333 251 ${x} ${y}`,'#552f30',2,.64);
 // Broken scale marks. A seeded plate, not a moving noise texture.
 for(const [g,x0,y0,w,h,n] of [[fore,51,50,391,200,2700],[hind,161,179,285,231,2100]]){const buckets=['','',''];for(let i=0;i<n;i++){const x=x0+rnd()*w,y=y0+rnd()*h,l=1.1+rnd()*3.2,angle=Math.atan2(235-y,445-x)+.19;const dx=(Math.cos(angle)*l).toFixed(1),dy=(Math.sin(angle)*l).toFixed(1);buckets[i%3]+=`M${x.toFixed(1)} ${y.toFixed(1)}l${dx} ${dy}`;}buckets.forEach((d,i)=>path(g,d,['#162935','#f7e5b2','#c9b68a'][i],[.9,.8,1.1][i],[.48,.33,.44][i]));}
 const specks=$('freckles');for(let i=0;i<17;i++){const t=i/16,x=81+t*304,y=111+122*Math.sin(t*1.56);node('ellipse',specks,{cx:x,cy:y,rx:1.3+4*Math.sin(Math.PI*t),ry:1+1.3*rnd(),fill:'#d3c7a0',transform:`rotate(${37-32*t} ${x} ${y})`});}
 const barbs=$('barbs');for(let i=0;i<31;i++){const t=i/31,x=443-81*t,y=179-72*t-5*Math.sin(Math.PI*t),w=4+12*Math.sin(Math.PI*t);path(barbs,`M${x} ${y}q${-w*.3} ${-w*.8} ${-w*1.05} ${-w*1.57}M${x} ${y}q${-w*.75} ${w*.3} ${-w*1.56} ${-w*.1}`,'#3f4033',1.35);}
 for(let i=0;i<12;i++){const t=i/12,y=260+t*88,w=13+4*Math.sin(Math.PI*t)-10*t*t;path($('segments'),`M${450-w} ${y}q${w} ${7-t*2} ${w*2} -1`,'#493b2b',2.3);path($('segments'),`M${451-w} ${y+2}q${w} 5 ${w*1.83} -1`,'#ffe0a0',1,.9);}
 for(let i=0;i<200;i++){const a=rnd()*Math.PI*2,r=Math.sqrt(rnd()),x=450+Math.cos(a)*21*r,y=230+Math.sin(a)*31*r;path($('fur'),`M${x} ${y}q${(x-450)*.08} 2 ${(x-450)*.21} ${2+rnd()*6}`,i%3===0?'#dbc48a':'#aa8458',.85,.82);}
 function xy(r,a){return `${(r*Math.sin(a)).toFixed(2)} ${(-r*Math.cos(a)).toFixed(2)}`;}
 function teeth(n,r,outer,skip){let d='';for(let i=0;i<n;i++)for(const [f,depth] of [[-.5,r],[-.31,r],[-.2,outer],[.18,outer],[.34,r]]){d+=(d?'L':'M')+xy(i===skip?r:depth,(i+f)*Math.PI*2/n);}return d+'Z';}
 const wr=document.querySelector('.wheelShape');path(wr,teeth(18,28,32,-1)+'M0-22a22 22 0 1 0 .01 0Z','#4b3927',1,1,'url(#gilt)').setAttribute('fill-rule','evenodd');
 // The large wheel visible under each eyespot carries the filed gap.
 const rr=$('ratchet');const cut=teeth(6,31,44,0);path(rr,cut,'#f1d8a4',1.3,1,'#a98250');node('circle',rr,{r:23,fill:'#253b40',stroke:'#635136','stroke-width':2});for(let i=0;i<3;i++)path(rr,`M0 0L${xy(25,i*2*Math.PI/3)}`,'#d9bd80',4);path(rr,'M-10-30Q0-33 10-30','#ffae86',2.4);node('circle',rr,{r:7,fill:'#a27e50',stroke:'#e4c98c'});
 const mainWheel=document.querySelector('#frame .wheelA');const mainface=node('g',mainWheel,{transform:'scale(.86)'});path(mainface,teeth(6,24,36,0),'#65452f',1.4,1,'url(#gilt)');node('circle',mainface,{r:17,fill:'#324647',stroke:'#c7a36a'});for(let i=0;i<3;i++)path(mainface,`M0 0L${xy(18,i*2*Math.PI/3)}`,'#d7b578',3);node('use',mainface,{href:'#pin'});
 const plate=$('plate'),lift=$('lift'),wind=$('wind');let turns=0,opened=false;document.querySelector('.actions').hidden=false;
 lift.addEventListener('click',()=>{opened=!opened;plate.classList.toggle('opened',opened);lift.setAttribute('aria-pressed',String(opened));lift.querySelector('b').textContent=opened?'Lay scales back':'Lift the scales';$('viewName').textContent=opened?'WING TRAIN EXPOSED':'DORSAL ASPECT';});
 const reports=['A little silence where the click ought to be. That second is yours.','One. The pawl finds the first brass shoulder.','Two. Both wings take up the slack.','Three. The eyespot turns on its pin.','Four. A fine dust of brass under the spring.','Five. Nothing left ahead of the pawl but air.'];
 wind.addEventListener('click',()=>{turns++;const tooth=turns%6,gifts=Math.floor(turns/6);plate.style.setProperty('--rot',`${turns*60}deg`);plate.style.setProperty('--back',`${-turns*90}deg`);rr.style.transform=`rotate(${turns*60}deg)`;plate.classList.remove('beat');void plate.getBoundingClientRect();plate.classList.add('beat');$('lost').textContent=String(gifts).padStart(2,'0');$('report').textContent=reports[tooth];document.querySelector('.guide').textContent=tooth?`Turn ${tooth} of 6 · ${reports[tooth].split('. ').slice(1).join('. ')}`:`Six turns. Five clicks. ${gifts===1?'One second':gifts+' seconds'} given away.`;});
})();