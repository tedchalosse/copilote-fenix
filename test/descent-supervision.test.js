'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Copilot}=require('../src/core/copilot');
const profile=require('../src/profiles/fenix-a320.json');
function fixture(){
 const messages=[],calls=[],questions=[];
 const co=new Copilot({profile,aircraft:{fcuAltitudeShown:async()=>3000,pushAltitude:async()=>{calls.push('push');return true;},setVerified:async(key,name,valid)=>{if(!valid())return false;calls.push([key,name]);return true;}},settings:{watchMcdu:false,auto:{flaps:false,gear:false}}});
 const st={phase:'descent',clearedFt:3000,plan:{callsign:'LAT5277',origin:'LFPG',dest:'LFQQ'},descentClearance:{ft:3000,mode:'immediate'},snapshot:{telemetryFresh:true}};
 co.atcLat=st;co.atcLatRecu=Date.now();co.phase='CRUISE';co.state={title:'Fenix A320',onGround:false,t:Date.now(),alt:20000,agl:19500,ias:280,vs:0,zulu:35900,lv:{N_FCU_ALTITUDE:3000}};
 co.flight.descentArmed={ft:3000,plan:JSON.stringify(st.plan)};co.on('bubble',v=>messages.push(v));co.ask=(id,en,fr,q)=>questions.push({id,...q});
 const observe=(n,changes={})=>{const t=co.flight.descentVerify?.started??Date.now();const now=t+n;co.atcLatRecu=now;co.state={...co.state,t:now,...changes};return co._verifyManagedDescent(co.state,now);};
 return {co,calls,messages,questions,observe};
}
test('ALT PUSH is sent only once, then three coherent samples establish actual descent but not the FMA mode',async()=>{
 const f=fixture();assert(await f.co._engageManagedDescent());assert.deepEqual(f.calls,['push']);assert.match(f.messages.at(-1).en,/check DES/);
 f.observe(1000,{alt:20000,vs:-700});f.observe(2000,{alt:19987,vs:-700});f.observe(2000,{alt:19987,vs:-700});f.observe(3000,{alt:19973,vs:-700});
 assert(f.co.flight.descentVerify);f.observe(4000,{alt:19960,vs:-700});assert.equal(f.co.flight.descentVerify,undefined);
 assert.match(f.messages.at(-1).fr,/Descente effective observée.*Confirme DES.*pas lu directement/);
 await f.co._engageManagedDescent();assert.deepEqual(f.calls,['push']);
});
test('remaining level with valid samples triggers one warning; neither retry nor OP DES is sent',async()=>{
 const f=fixture();await f.co._engageManagedDescent();for(let n=1000;n<=20000;n+=1000)f.observe(n);
 assert.match(f.messages.at(-1).fr,/Aucune descente soutenue.*aucun nouvel appui/);assert.equal(f.co.flight.descentVerify,undefined);assert.deepEqual(f.calls,['push']);
});
test('missing FCU, stale frames and manual altitude changes are distinguished; no claim of managed mode',async()=>{
 const f=fixture();await f.co._engageManagedDescent();f.observe(20000,{lv:{}});assert.match(f.messages.at(-1).fr,/indisponibles/);assert(!f.co.flight.descentVerify);
 const g=fixture();await g.co._engageManagedDescent();const start=g.co.flight.descentVerify.started;g.co.atcLatRecu=start+22000;g.co._verifyManagedDescent({...g.co.state,t:start+1000,vs:-700},start+22000);assert(g.co.flight.descentVerify);assert.equal(g.messages.length,1);
 g.observe(23000,{lv:{N_FCU_ALTITUDE:4000}});assert.match(g.messages.at(-1).fr,/Altitude FCU modifiée/);assert(!g.co.flight.descentVerify);
 const h=fixture();await h.co._engageManagedDescent();h.co.setAtcLat({...h.co.atcLat,clearedFt:6000});assert(!h.co.flight.descentVerify);
});
test('configuration advice is read-only and once per approach; actions wait for a valid phase, measured selector, speed and height',async()=>{
 const f=fixture(),co=f.co;co.phase='DESCENT';co.state={...co.state,agl:6200,ias:245,vs:-800,lv:{S_FC_FLAPS:0,S_MIP_GEAR:0}};co.view=co._buildView(co.state);
 co._approachPreparation(co.state);co._approachPreparation(co.state);assert.equal(f.messages.length,1);assert.match(f.messages[0].fr,/225 kt/);assert.equal(f.calls.length,0);
 co.phase='APPROACH';co._approachConfig(co.state);assert.equal(f.questions.length,0);
 co.state={...co.state,t:Date.now(),ias:220};co._approachConfig(co.state);assert.equal(f.questions[0].id,'flaps-1-dn');assert.equal(f.questions[0].auto,false);
 co.state={...co.state,ias:230};assert(!f.questions[0].valid());await f.questions[0].onYes();assert.equal(f.calls.length,0);
 co.state={...co.state,t:Date.now(),ias:210};co._approachConfig(co.state);await f.questions[1].onYes();assert.deepEqual(f.calls,[['flaps','1']]);
 co.state={...co.state,agl:490,lv:{S_FC_FLAPS:2,S_MIP_GEAR:0},ias:170};co._approachConfig(co.state);assert.equal(f.questions.length,2);
});
test('gear is not proposed above speed threshold and stale/non-Fenix/unknown configuration cannot command',()=>{
 const f=fixture(),co=f.co;co.phase='APPROACH';co.state={...co.state,t:Date.now(),agl:2300,ias:225,vs:-600,lv:{S_FC_FLAPS:2,S_MIP_GEAR:0}};co.view=co._buildView(co.state);
 co._approachConfig(co.state);assert.equal(f.questions.length,0);co.state.ias=190;co._approachConfig(co.state);assert.equal(f.questions[0].id,'gear-down');
 co.state.t=Date.now()-4000;assert(!f.questions[0].valid());co.state.t=Date.now();co.state.lv.S_MIP_GEAR=null;co._approachConfig(co.state);assert.equal(f.questions.length,1);
});
