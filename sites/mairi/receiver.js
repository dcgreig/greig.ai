'use strict';
(() => {
 const $=id=>document.getElementById(id);
 const records=[
 ['01 / RAIN OVER BELLGLASS','LOW PRESSURE · WATERLINE UNKNOWN','The rain began at 03:12 and continued after the valley was filled.\nThe old roofs are still keeping it out.'],
 ['02 / WIND IN THE NORTH ORCHARD','DIRECTION VARIABLE · TREES REMOVED','Nothing grows here now but the wind remembers every row.\nListen for the branches crossing one another.'],
 ['03 / FROST AT STATION NULL','VISIBILITY: PERFECT · TRAINS: NONE','The platform lights are on.\nThe timetable is blank.\nSomething cold is waiting beneath the rails.'],
 ['04 / THUNDER IN THE SALT ARCHIVE','ELECTRICAL EVENT · CATALOGUE DAMAGED','The storm passed through the shelves without disturbing the dust.\nEvery jar is warm to the touch.'],
 ['RECORD 05 / WEATHER IN THE WALLS','SOURCE: IMMEDIATE · STATUS: STILL ARRIVING','There is a soft rain on the other side of the room.\nIt stops when you stop listening.']
 ];
 const key='weather-engine:impression-iii', turn=$('turn'),shutter=$('shutter'),letter=$('letter'),drawer=$('drawer'),reset=$('reset');
 let bits=0;try{bits=Number(localStorage.getItem(key))||0}catch{}bits=Number.isInteger(bits)&&bits>=0&&bits<=31?bits:0;
 let returning=bits===31, current=-1,turns=0,opened=false,sealed=false,awaiting=false,linger=0;
 const persist=()=>{try{if(bits)localStorage.setItem(key,String(bits));else localStorage.removeItem(key)}catch{}};
 const draw=()=>{if(typeof window.WeatherPlate==='function')window.WeatherPlate(Math.max(0,current),opened)};
 const register=()=>{let count=0;[...$('index').children].forEach((li,i)=>{const on=!!(bits&(1<<i));li.classList.toggle('marked',on);if(on)count++});$('marks').textContent=`${count} / 4 RECORDED`;let complete=bits===31;if(complete&&$('arrival').hidden){$('news').textContent='You have not summoned the storm. You have given it somewhere to arrive. Unfiled specimen available below the shutter.'}$('arrival').hidden=!complete;sealReset(false)};
 function sealReset(on){sealed=on;reset.textContent=on?'Confirm reset':'Reset the apparatus'}
 function setShutter(on){opened=on;shutter.setAttribute('aria-expanded',String(on));$('note').hidden=!on;shutter.lastChild.textContent=on?' CLOSE THE LISTENING SHUTTER':' OPEN THE LISTENING SHUTTER';if(on){bits|=16;persist()}draw();register()}
 function receive(){current=awaiting?4:(current+1)%4;awaiting=false;turns++;document.body.style.setProperty('--turn',`${-44+turns*70}deg`);document.body.classList.add('receiving');const [title,condition,passage]=records[current];$('record').textContent=title;$('reading').textContent=condition;$('prose').textContent=passage;$('signal').textContent=`SIGNAL: RETURNING / 0${current+1}`;if(current<4){bits|=(1<<current);persist()}else{letter.open=false;$('post').hidden=true}draw();register()}
 turn.addEventListener('click',receive);shutter.addEventListener('click',()=>setShutter(!opened));
 drawer.addEventListener('toggle',()=>{clearTimeout(linger);if(drawer.open)linger=setTimeout(()=>{if(drawer.open)$('yesterday').hidden=false},3400)});
 letter.addEventListener('toggle',()=>{awaiting=returning&&letter.open});
 $('post').querySelector('a').addEventListener('click',()=>turn.focus());
 reset.addEventListener('blur',()=>sealReset(false));reset.addEventListener('click',()=>{if(!sealed){sealReset(true);return}clearTimeout(linger);bits=0;persist();returning=false;current=-1;turns=0;awaiting=false;letter.open=false;drawer.open=false;$('yesterday').hidden=true;$('post').hidden=true;document.body.classList.remove('receiving');document.body.style.removeProperty('--turn');$('signal').textContent='PRESSURE: UNCLAIMED';$('reading').textContent='RECEIVING SLIP / —';$('record').textContent='Some storms have nowhere left to go.';$('prose').textContent='';setShutter(false);$('news').textContent='Apparatus reset.';turn.focus()});
 for(const el of [turn,shutter,reset])el.hidden=false;
 $('post').hidden=!returning;if(returning)document.querySelector('.register').before($('post'));
 register();
})();