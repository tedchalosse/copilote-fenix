'use strict';
// Standard telemetry is a corroborating indication, not direct FMA text.
// Fenix custom autopilot may not populate every SimVar: fail closed.
// MSFS SDK: AUTOPILOT APPROACH CAPTURED, NAV1 LOCK, NAV HAS LOCALIZER/GLIDE SLOPE,
// NAV LOC AIRPORT IDENT and runway number/designator.
// Fenix cockpit inputs/outputs: https://hubhop.mobiflight.com/aircraft/msfs/fenixsim/a320/autopilot/
const V=[['locLamp','L:I_FCU_LOC','number'],['apprLamp','L:I_FCU_APPR','number'],
 ['counter','L:S_FCU_APPR','number'],['power','L:B_FCU_POWER','number'],
 ['captured','AUTOPILOT APPROACH CAPTURED','bool'],['navLock','AUTOPILOT NAV1 LOCK','bool'],
 ['gpsNav1','GPS DRIVES NAV1','bool'],['hasLoc','NAV HAS LOCALIZER:1','bool'],
 ['hasGs','NAV HAS GLIDE SLOPE:1','bool'],['cdi','NAV CDI:1','number'],
 ['runway','NAV LOC RUNWAY NUMBER:1','number'],['designator','NAV LOC RUNWAY DESIGNATOR:1','number']];
function runwayName(p) {
 if(!Number.isInteger(p?.runway)||p.runway<1||p.runway>36||![0,1,2,3].includes(p.designator))return null;
 return String(p.runway).padStart(2,'0')+['','L','R','C'][p.designator];
}
function proof(s,st,at,now=Date.now()){
 const p=s?.appr, assigned=st?.runwayAssignment?.arr;
 if(!p||!Number.isFinite(s.t)||now-s.t<0||now-s.t>1500||!Number.isFinite(p.t)||now-p.t<0||now-p.t>1200||
    !Number.isFinite(at)||now-at<0||now-at>4000||s.onGround!==false||!Number.isFinite(s.agl)||s.agl<500||s.agl>6000||
    !Number.isFinite(s.ias)||s.ias<100||s.ias>245||!Number.isFinite(s.vs)||s.vs>500||
    !/fenix|fnx/i.test(s.title||'')||!['approach','final'].includes(st?.phase)||st.expect||
    !['approach','landing'].includes(assigned?.status)||!st.plan?.callsign||assigned.callsign!==st.plan.callsign||
    assigned.dest!==st.plan.dest||assigned.origin!==st.plan.origin||assigned.rwy!==st.arrRwy||
    p.airport!==assigned.dest||runwayName(p)!==assigned.rwy||
    p.power!==1||p.locLamp!==1||p.apprLamp!==0||!Number.isSafeInteger(p.counter)||p.counter<0||p.counter%2!==0||
    p.captured!==1||p.navLock!==1||p.gpsNav1!==0||p.hasLoc!==1||p.hasGs!==1||
    !Number.isFinite(p.cdi)||Math.abs(p.cdi)>18) return null;
 return {key:[assigned.callsign,assigned.origin,assigned.dest,assigned.generatedAt||0,assigned.rwy].join('/'),sample:p.t};
}
module.exports={V,proof};
