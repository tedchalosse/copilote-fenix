'use strict';
// Connexion à MSFS 2024 par SimConnect : lecture de l'état de l'avion et des variables L: du Fenix,
// écriture d'une variable L: (solution de secours si l'interface du Fenix ne répond pas).

const { EventEmitter } = require('events');
const {
  open, Protocol, SimConnectConstants, SimConnectDataType, SimConnectPeriod, RawBuffer, EventFlag,
} = require('node-simconnect');

// Variables standard du simulateur, dans cet ordre exact.
const SIMVARS = [
  ['ias', 'AIRSPEED INDICATED', 'knots'],
  ['alt', 'INDICATED ALTITUDE', 'feet'],
  ['agl', 'PLANE ALT ABOVE GROUND', 'feet'],
  ['vs', 'VERTICAL SPEED', 'feet per minute'],
  ['onGround', 'SIM ON GROUND', 'bool'],
  ['gs', 'GROUND VELOCITY', 'knots'],
  ['eng1', 'GENERAL ENG COMBUSTION:1', 'bool'],
  ['eng2', 'GENERAL ENG COMBUSTION:2', 'bool'],
  ['n1_1', 'TURB ENG N1:1', 'percent'],
  ['n1_2', 'TURB ENG N1:2', 'percent'],
  ['zulu', 'ZULU TIME', 'seconds'],
  ['slp', 'SEA LEVEL PRESSURE', 'millibars'],
  ['parkBrake', 'BRAKE PARKING POSITION', 'bool'],
  ['gearPos', 'GEAR CENTER POSITION', 'percent over 100'],
  ['rev1', 'TURB ENG REVERSE NOZZLE PERCENT:1', 'percent'],
  ['spoilers', 'SPOILERS LEFT POSITION', 'percent over 100'],
  ['accel', 'ACCELERATION BODY Z', 'feet per second squared'],
];

const DEF_STATE = 1;
const DEF_TITLE = 2;
const DEF_XPDR = 3;
const REQ_STATE = 1;
const REQ_TITLE = 2;
const REQ_XPDR = 3;
const DEF_BRAKES = 4;
const REQ_BRAKES = 4;
const DEF_APPR=5,REQ_APPR=5;
const {V:APPROACH_VARS}=require('./fcu-appr-proof');
const {MONITOR_VARS}=require('./approach-monitor');
const DEF_MONITOR=6,REQ_MONITOR=6;
// Guarded mode: generic telemetry is independent of every Fenix-specific
// variable, with identity from the SAME response as its data.
const DEF_GENERIC=7;
const DEF_A350_LIGHTS=8;
const DEF_IFLY_SDK=9, DEF_IFLY_FLAPS=10;
const {identifyIFly,is737Related,SDK_VARS,FLAP_VAR}=require('./ifly-readonly');
const IFLY_DEFS=Object.freeze({iflySdk:[DEF_IFLY_SDK,SDK_VARS.map(([key,name])=>[key,'L:'+name,'number']),'ifly-sdk-v1.5-lvar'],iflyFlaps:[DEF_IFLY_FLAPS,[['flapsHandleIndex',FLAP_VAR,'number']],'msfs-flaps-handle-index']});
const A350_LIGHT_VARS=[
  ['navRaw','LIGHT NAV:0','bool'], ['mask','LIGHT ON STATES','mask'],
  ['navExists','ELECTRICAL CIRCUIT EXISTS:20','bool'],
  ['gs','GROUND VELOCITY','knots'], ['ias','AIRSPEED INDICATED','knots'],
  ['onGround','SIM ON GROUND','bool'], ['agl','PLANE ALT ABOVE GROUND','feet'],
  ['eng1','GENERAL ENG COMBUSTION:1','bool'], ['eng2','GENERAL ENG COMBUSTION:2','bool'],
  ['parkBrake','BRAKE PARKING POSITION','bool'],
];
// SDK generic candidate only; no iniBuilds switch or animation proof.
// Explicit ON/OFF, never toggle. Modern electrical system type index 0
// targets all circuits of the given light type (legacy: first circuit).
// Explicit one-shot generic indications only. No aircraft-specific mapping.
const MANUAL_A350=Object.freeze({
  nav:[20,[['nav','LIGHT NAV:0','bool','bool'],['lightMask','LIGHT ON STATES','mask',0,1023],['navExists','ELECTRICAL CIRCUIT EXISTS:20','bool','bool']]],
  flaps:[21,[['flapsHandleIndex','FLAPS HANDLE INDEX','number',0,20]]],
  gear:[22,[['gearHandle','GEAR HANDLE POSITION','bool','bool'],['gearCenter','GEAR CENTER POSITION','percent over 100',0,1]]],
  fcu:[23,[['altitude','AUTOPILOT ALTITUDE LOCK VAR:1','feet',-1500,60000],['heading','AUTOPILOT HEADING LOCK DIR:1','degrees',0,360]]],
  appr:[24,[['approachHold','AUTOPILOT APPROACH HOLD','bool','bool']]],
  apu:[25,[['apuSwitch','APU SWITCH','bool','bool'],['apuRpm','APU PCT RPM','percent over 100',0,2]]],
});
const A350_NAV_EVENTS=Object.freeze({true:[8201,'NAV_LIGHTS_ON'],false:[8202,'NAV_LIGHTS_OFF']});
const parkedA350=s=>!!s&&s.onGround===true&&s.parkBrake===true&&s.eng1===0&&s.eng2===0&&
  Number.isFinite(s.gs)&&s.gs>=0&&s.gs<=1&&Number.isFinite(s.ias)&&s.ias>=0&&s.ias<=3&&
  Number.isFinite(s.agl)&&s.agl>=-5&&s.agl<=15;
const EVENT_AIRCRAFT_LOADED=8101, EVENT_FLIGHT_LOADED=8102;
const EVENT_SIM_STOP=8103, EVENT_SIM_START=8104, EVENT_SIM_STATE=8105, EVENT_PAUSE=8106;
const MAX_FRAME_AGE=1500;
const cleanTitle = v => typeof v==='string' ? v.replace(/\0.*$/,'').trim() : '';
let nextTempDef = 100;

class Sim extends EventEmitter {
  constructor(log, options = {}) {
    super();
    this.log = log || (() => {});
    this.handle = null;
    this.connected = false;
    this.lvars = [];
    this.state = {};
    this.title = '';
    this._timer = null;
    this._retry = null;
    this._stopped = false;
    this._writeDefs = new Map();
    this._simEvents = new Map();
    // Legacy callers/tests can keep existing data definitions. Production
    // must supply an explicit Fenix identity predicate.
    this._isFenixTitle = typeof options.isFenixTitle === 'function' ? options.isFenixTitle : null;
    this._isA350Title = typeof options.isA350Title === 'function' ? options.isA350Title : null;
    this._inputDiagnostic = null;
    this._a350LightSession=null;
    this._a350LightFrame=null;
    this._a350LightHold=null;
    this._a350LightAttempted=false;
    this._a350LightDefined=false;
    this._a350Mapped=new Set();
    this._a350Sent=new Map();
    this._a350LastDispatch=null;
    this._a350Manual=null;this._a350ManualDefs=new Map();
    this._iflyDefs=new Map();this._iflyFrames={};this._iflyRequestAt=0;
    this.genericState = null;
    this.titleAt = null;
    this.epoch = 0;
    this._guardRequests = new Map();
    this._guardSequence = 10000;
    this._lastGenericRequest = 0;
    this._lastDetailRequest = 0;
    this._simRunning = null;
    this._simPaused = false;
    this._fenixDefined = false;
  }

  setLvars(names) {
    this.lvars = Array.from(new Set(names));
  }

  start() {
    this._stopped = false;
    this._connect();
  }

  stop() {
    this._stopped = true;
    clearTimeout(this._retry);
    clearInterval(this._timer);
    if(this._isFenixTitle) {this._simRunning=false;this._invalidateIdentity('stopped');}
    try { if (this.handle) this.handle.close(); } catch {}
  }

  async _connect() {
    if (this._stopped || this.handle) return;
    // une tentative qui ne répond pas (simu en plein chargement) n'en bloque pas d'autres : au bout de 30 s
    // on en lance une nouvelle, et la première qui répond gagne (les suivantes sont refermées)
    const slow = setTimeout(() => { if (!this.handle && !this._stopped) { this.log('SimConnect : le simulateur ne répond pas encore, nouvelle tentative'); this._connect(); } }, 30000);
    try {
      const { recvOpen, handle } = await open('Copilote Fenix', Protocol.KittyHawk);
      clearTimeout(slow);
      if (this._stopped || this.handle) { try { handle.close(); } catch {} return; }
      clearTimeout(this._retry);
      this.handle = handle;
      this.log(`SimConnect connecté : ${recvOpen.applicationName}`);
      this._define();
      handle.on('simObjectData', (d) => {if(this.handle===handle)this._onData(d);});
      if(this._isFenixTitle)this._subscribeIdentityEvents(handle);
      // exceptions : pendant le chargement (menu du simu, avion pas encore là), MSFS refuse les demandes ; on le note une fois
      this._exc = 0; this._excAt = 0;
      handle.on('exception', (e) => {
        this._exc++;
        if (Date.now() - this._excAt > 60000) { this._excAt = Date.now(); this.log(`SimConnect : demande refusée (exception ${e.exception}, normal pendant le chargement du simu)`); }
      });
      this._lastData = Date.now();
      const down = (why) => {
        if (this.handle !== handle) return;
        this.handle = null; // avant close() : close() peut rappeler down()
        this.log('SimConnect déconnecté' + (why ? ' : ' + why : '') + ' — nouvel essai toutes les 5 s');
        try { handle.close(); } catch {}
        clearInterval(this._timer);
        if(this._isFenixTitle){this._simRunning=null;this._invalidateIdentity('disconnect');}
        this._setConnected(false);
        this._scheduleRetry();
      };
      handle.on('quit', () => down('simulateur fermé'));
      handle.on('close', () => down('liaison fermée'));
      handle.on('error', (e) => down(e && e.message));
      this._down = down;
      this._setConnected(true);
      this._timer = setInterval(() => this._request(), 250);
    } catch (e) {
      clearTimeout(slow);
      if (this.handle) return;
      // simu pas lancé ou pas prêt : on réessaie, et on le note une fois par minute
      if (Date.now() - (this._failAt || 0) > 60000) { this._failAt = Date.now(); this.log('SimConnect : pas de connexion (' + (e && e.message || e) + '), nouvel essai toutes les 5 s'); }
      this._setConnected(false);
      this._scheduleRetry();
    }
  }

  _scheduleRetry() {
    if (this._stopped) return;
    clearTimeout(this._retry);
    this._retry = setTimeout(() => this._connect(), 5000);
  }

  _setConnected(v) {
    if (this.connected !== v) {
      this.connected = v;
      this.emit('connection', v);
    }
  }

  _define() {
    if(this._isFenixTitle){this._defineGuarded();return;}
    const h = this.handle;
    for (const [, name, unit] of SIMVARS) {
      h.addToDataDefinition(DEF_STATE, name, unit, SimConnectDataType.FLOAT64);
    }
    for (const lv of this.lvars) {
      h.addToDataDefinition(DEF_STATE, `L:${lv}`, 'number', SimConnectDataType.FLOAT64);
    }
    h.addToDataDefinition(DEF_TITLE, 'TITLE', null, SimConnectDataType.STRING256);
    // transpondeur à part : si le simu refuse cette variable, le reste continue de marcher
    h.addToDataDefinition(DEF_XPDR, 'TRANSPONDER CODE:1', 'Bco16', SimConnectDataType.FLOAT64);
    // Diagnostic facultatif, isolé de la télémétrie de vol principale.
    this.brakes = null;
    this.brakesDefined = false;
    try {
      h.addToDataDefinition(DEF_BRAKES, 'BRAKE LEFT POSITION', 'percent', SimConnectDataType.FLOAT64);
      h.addToDataDefinition(DEF_BRAKES, 'BRAKE RIGHT POSITION', 'percent', SimConnectDataType.FLOAT64);
      this.brakesDefined = true;
    } catch (e) { this.log('Diagnostic freins indisponible : ' + e.message); }
    // Optional APPR evidence separate from all main flight/LVAR data.
    this.appr=null;this.apprDefined=false;
    try{
      for(const [,name,unit] of APPROACH_VARS)h.addToDataDefinition(DEF_APPR,name,unit,SimConnectDataType.FLOAT64);
      h.addToDataDefinition(DEF_APPR,'NAV LOC AIRPORT IDENT:1',null,SimConnectDataType.STRING8);
      this.apprDefined=true;
    }catch(e){this.log('LOC/APPR : données facultatives indisponibles');}
    // Read-only approach-monitor evidence, isolated from the flight and APPR control
    // definitions. An unsupported optional variable cannot break base telemetry.
    this.monitor=null;this.monitorDefined=false;
    try{
      for(const [,name,unit] of MONITOR_VARS)h.addToDataDefinition(DEF_MONITOR,name,unit,SimConnectDataType.FLOAT64);
      this.monitorDefined=true;
    }catch(e){this.log('Surveillance approche : données facultatives indisponibles');}
    this.xpdr = undefined;
    this._titleCounter = 0;
    this._simEvents = new Map(); // à refaire après chaque reconnexion
    this._writeDefs = new Map(); // idem pour les écritures de variables L:
  }

  _request() {
    if (!this.handle) return;
    // surveillance : plus aucune donnée depuis 20 s alors que l'avion répondait → on relance la connexion
    if (this._gotData && Date.now() - this._lastData > 20000 && this._down) { this._gotData = false; this._down('plus de données depuis 20 s'); return; }
    if(this._isFenixTitle){
      if(this.title&&!this._fresh(this.titleAt))this._invalidateIdentity('identity-stale');
      this._guardedRequest('generic',DEF_GENERIC);
      return;
    }
    try {
      this.handle.requestDataOnSimObject(REQ_STATE, DEF_STATE, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.ONCE);
      if (this._titleCounter % 4 === 0) this.handle.requestDataOnSimObject(REQ_XPDR, DEF_XPDR, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.ONCE);
      if (this._titleCounter++ % 20 === 0) {
        this.handle.requestDataOnSimObject(REQ_TITLE, DEF_TITLE, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.ONCE);
      }
      if(this.apprDefined){try{this.handle.requestDataOnSimObject(REQ_APPR,DEF_APPR,SimConnectConstants.OBJECT_ID_USER,SimConnectPeriod.ONCE);}catch{this.apprDefined=false;this.appr=null;}}
      if(this.monitorDefined){try{this.handle.requestDataOnSimObject(REQ_MONITOR,DEF_MONITOR,SimConnectConstants.OBJECT_ID_USER,SimConnectPeriod.ONCE);}catch{this.monitorDefined=false;this.monitor=null;}}
      if (this.brakesDefined) {
        try { this.handle.requestDataOnSimObject(REQ_BRAKES, DEF_BRAKES, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.ONCE); }
        catch (e) { this.brakesDefined = false; this.brakes = null; this.log('Diagnostic freins indisponible : '+e.message); }
      }
    } catch (e) {
      this.log('SimConnect : demande refusée ' + e.message);
    }
  }

  _onData(d) {
    if(this._isFenixTitle){this._onGuardedData(d);return;}
    if (d.requestID === REQ_TITLE) {
      this.title = d.data.readString256();
      return;
    }
    if (d.requestID === REQ_XPDR) { this.xpdr = d.data.readFloat64(); return; }
    if(d.requestID===REQ_APPR){
      try{const p={};for(const [key] of APPROACH_VARS)p[key]=d.data.readFloat64();p.airport=d.data.readString8().trim().toUpperCase();p.t=Date.now();this.appr=p;}
      catch{this.appr=null;}
      return;
    }
    if(d.requestID===REQ_MONITOR){
      try{const p={};for(const [key] of MONITOR_VARS)p[key]=d.data.readFloat64();p.t=Date.now();this.monitor=p;}
      catch{this.monitor=null;}
      return;
    }
    if (d.requestID === REQ_BRAKES) {
      const left = d.data.readFloat64(), right = d.data.readFloat64();
      const valid = n => Number.isFinite(n) && n >= 0 && n <= 100;
      this.brakes = { left: valid(left) ? left : null, right: valid(right) ? right : null, t: Date.now() };
      return;
    }
    if (d.requestID !== REQ_STATE) return;
    this._lastData = Date.now(); this._gotData = true;
    const s = {};
    for (const [key] of SIMVARS) s[key] = d.data.readFloat64();
    s.lv = {};
    for (const lv of this.lvars) s.lv[lv] = d.data.readFloat64();
    s.onGround = s.onGround > 0.5;
    s.parkBrake = s.parkBrake > 0.5;
    s.enginesRunning = (s.eng1 > 0.5 ? 1 : 0) + (s.eng2 > 0.5 ? 1 : 0);
    s.title = this.title;
    s.xpdr = this.xpdr;
    s.t = Date.now();
    if (this.brakes && s.t - this.brakes.t <= 1000) s.brakes = {...this.brakes};
    if(this.appr&&s.t-this.appr.t<=1200)s.appr={...this.appr};
    if(this.monitor&&s.t>=this.monitor.t&&s.t-this.monitor.t<=1200)s.monitor={...this.monitor};
    this.state = s;
    this.emit('state', s);
  }

  _fresh(t, now=Date.now(), max=MAX_FRAME_AGE){
    return Number.isFinite(t)&&now>=t&&now-t<=max;
  }

  _fenixTitle(title){
    if(!this._isFenixTitle||!title||is737Related(title))return false;
    try{return this._isFenixTitle(title)===true;}catch{return false;}
  }

  _invalidateIdentity(reason,title='',titleAt=null){
    if(!this._isFenixTitle)return;
    if(this._inputDiagnostic)this._inputDiagnostic.cancel();
    if(this._a350Manual)this._a350Manual.cancel();
    this.disableA350GroundLights();this._a350Sent.clear();this._a350LastDispatch=null;
    this.epoch++;
    this.title=cleanTitle(title);
    this.titleAt=titleAt;
    this.state={};
    this.genericState=null;
    this._iflyFrames={};this._iflyRequestAt=0;
    this.brakes=null;this.appr=null;this.monitor=null;this.xpdr=undefined;this._xpdrAt=null;
    this._guardRequests.clear();
    this._lastGenericRequest=0;this._lastDetailRequest=0;this._lastExtraRequest={};
    this.emit('identity',{title:this.title,titleAt:this.titleAt,epoch:this.epoch,reason});
  }

  _subscribeIdentityEvents(handle){
    if(typeof handle.subscribeToSystemEvent!=='function')return;
    const subscribe=(id,name)=>{
      try{handle.subscribeToSystemEvent(id,name);}catch{}
    };
    // These are SimConnect system events, NOT aircraft-control events.
    subscribe(EVENT_AIRCRAFT_LOADED,'AircraftLoaded');
    subscribe(EVENT_FLIGHT_LOADED,'FlightLoaded');
    subscribe(EVENT_SIM_STOP,'SimStop');
    subscribe(EVENT_SIM_START,'SimStart');
    subscribe(EVENT_SIM_STATE,'Sim');
    subscribe(EVENT_PAUSE,'Pause_EX1');
    const onEvent=e=>{
      if(this.handle!==handle)return;
      const id=e?.clientEventId;
      if(id===EVENT_PAUSE){
        const paused=Number(e.data)!==0;
        if(paused!==this._simPaused){this._simPaused=paused;this._gotData=false;this._invalidateIdentity(paused?'paused':'unpaused');}
      }else if(id===EVENT_AIRCRAFT_LOADED||id===EVENT_FLIGHT_LOADED){
        // Never expose the returned local path. Discard all outstanding requests.
        this._gotData=false;this._invalidateIdentity(id===EVENT_AIRCRAFT_LOADED?'aircraft-loaded':'flight-loaded');
      }else if(id===EVENT_SIM_STOP||id===EVENT_SIM_START){
        this._simRunning=id===EVENT_SIM_START;this._gotData=false;
        this._invalidateIdentity(id===EVENT_SIM_STOP?'sim-stop':'sim-start');
      }else if(id===EVENT_SIM_STATE&&this._simRunning!==(e.data===1)){
        this._simRunning=e.data===1;this._gotData=false;
        this._invalidateIdentity(this._simRunning?'sim-start':'sim-stop');
      }
    };
    handle.on('event',onEvent);
    handle.on('eventFilename',onEvent);
  }

  _defineGuarded(){
    const h=this.handle;
    this._simRunning=null;this._simPaused=false;this._gotData=false;
    this._fenixDefined=false;this._fenixDefineAttempted=false;
    this._fenixExtras={};
    this._a350LightAttempted=false;this._a350LightDefined=false;this._a350Mapped.clear();this._a350ManualDefs.clear();
    this._iflyDefs.clear();
    this._simEvents=new Map();this._writeDefs=new Map();
    this._invalidateIdentity('connect');
    for(const [,name,unit] of SIMVARS)h.addToDataDefinition(DEF_GENERIC,name,unit,SimConnectDataType.FLOAT64);
    h.addToDataDefinition(DEF_GENERIC,'TITLE',null,SimConnectDataType.STRING256);
    // Fenix data definitions are bound lazily only after a genuine generic
    // frame identifies the Fenix. A350 and unknown modes never define LVARs.
  }

  _defineFenixGuarded(){
    if(this._fenixDefined)return true;
    if(this._fenixDefineAttempted)return false;
    this._fenixDefineAttempted=true;
    const h=this.handle, appendTitle=def=>h.addToDataDefinition(def,'TITLE',null,SimConnectDataType.STRING256);
    try{
      for(const [,name,unit] of SIMVARS)h.addToDataDefinition(DEF_STATE,name,unit,SimConnectDataType.FLOAT64);
      for(const lv of this.lvars)h.addToDataDefinition(DEF_STATE,`L:${lv}`,'number',SimConnectDataType.FLOAT64);
      appendTitle(DEF_STATE);
      this._fenixDefined=true;
    }catch{this.log('SimConnect : télémétrie Fenix indisponible');return false;}
    const opt=(key,def,setup)=>{
      try{setup();appendTitle(def);this._fenixExtras[key]=def;}
      catch{this.log('SimConnect : données Fenix facultatives indisponibles');}
    };
    opt('xpdr',DEF_XPDR,()=>h.addToDataDefinition(DEF_XPDR,'TRANSPONDER CODE:1','Bco16',SimConnectDataType.FLOAT64));
    opt('brakes',DEF_BRAKES,()=>{
      h.addToDataDefinition(DEF_BRAKES,'BRAKE LEFT POSITION','percent',SimConnectDataType.FLOAT64);
      h.addToDataDefinition(DEF_BRAKES,'BRAKE RIGHT POSITION','percent',SimConnectDataType.FLOAT64);
    });
    opt('appr',DEF_APPR,()=>{
      for(const [,name,unit] of APPROACH_VARS)h.addToDataDefinition(DEF_APPR,name,unit,SimConnectDataType.FLOAT64);
      h.addToDataDefinition(DEF_APPR,'NAV LOC AIRPORT IDENT:1',null,SimConnectDataType.STRING8);
    });
    opt('monitor',DEF_MONITOR,()=>{
      for(const [,name,unit] of MONITOR_VARS)h.addToDataDefinition(DEF_MONITOR,name,unit,SimConnectDataType.FLOAT64);
    });
    return true;
  }

  _guardedRequest(kind,def){
    if(!this.handle)return;
    const now=Date.now();
    for(const [id,p] of this._guardRequests)if(!this._fresh(p.at,now))this._guardRequests.delete(id);
    // Unique per request, so delayed responses cannot re-arm a session even
    // when the user has left and loaded the same Fenix TITLE again.
    const id=++this._guardSequence;
    this._guardRequests.set(id,{kind,def,at:now,epoch:this.epoch,title:this.title});
    try{
      this.handle.requestDataOnSimObject(id,def,SimConnectConstants.OBJECT_ID_USER,SimConnectPeriod.ONCE);
    }catch{this._guardRequests.delete(id);}
  }

  _readGenericNumbers(buf){
    const s={};
    for(const [key] of SIMVARS){const n=buf.readFloat64();s[key]=Number.isFinite(n)?n:null;}
    // SDK: zero means false, nonzero (especially -1 or +1) means true.
    const bool=n=>Number.isFinite(n)?n!==0:null;
    const b1=bool(s.eng1),b2=bool(s.eng2);
    s.onGround=bool(s.onGround);s.parkBrake=bool(s.parkBrake);
    s.eng1=b1===null?null:Number(b1);s.eng2=b2===null?null:Number(b2);
    s.enginesRunning=b1===null||b2===null?null:Number(b1)+Number(b2);
    return s;
  }

  _acceptIdentity(title,req,now){
    if(this._simRunning===false||this._simPaused||!title)return false;
    if(title!==this.title){
      this._invalidateIdentity('title',title,now);
    }else if(!this._fresh(this.titleAt,now)){
      this._invalidateIdentity('identity-stale',title,now);
    }
    this.titleAt=now;
    this._lastGenericRequest=req;
    return true;
  }

  _onGuardedData(d){
    const id=d?.requestID, p=this._guardRequests.get(id), now=Date.now();
    if(!p)return;
    this._guardRequests.delete(id);
    if(p.epoch!==this.epoch||!this._fresh(p.at,now)||this._simRunning===false||this._simPaused)return;
    if(d.defineID!==undefined&&d.defineID!==p.def)return;
    if(p.kind!=='generic'&&p.kind!=='detail'&&id<=(this._lastExtraRequest[p.kind]||0))return;
    const data=d.data;
    try{
      if(p.kind==='generic'){
        if(id<=this._lastGenericRequest)return;
        const s=this._readGenericNumbers(data);
        const title=cleanTitle(data.readString256());
        if(!title){if(this.title)this._invalidateIdentity('title-missing');return;}
        if(!this._acceptIdentity(title,id,now))return;
        this._lastData=now;this._gotData=true;
        const frame={...s,title,titleAt:now,t:now,epoch:this.epoch,detailed:false,paused:false};
        this.genericState=frame;
        this.emit('genericState',frame);
        if(this.genericState===frame&&frame.epoch===this.epoch&&this._canReadIFly(this.epoch,title))this._pollIFly(now);
        if(this._canReadA350Lights(this.epoch)&&this._a350LightDefined){
          if(!parkedA350(frame)){this._a350LightHold=null;}
          this._guardedRequest('a350lights',DEF_A350_LIGHTS);
        }
        // Request detailed Fenix data ONLY following a freshly identified
        // generic frame. Do not query Fenix LVARs in A350/unknown flight.
        if(this.genericState===frame&&frame.epoch===this.epoch&&
           this._fenixTitle(title)&&this._defineFenixGuarded()){
          this._guardedRequest('detail',DEF_STATE);
          for(const [kind,def] of Object.entries(this._fenixExtras))this._guardedRequest(kind,def);
        }
        return;
      }
      if(Object.hasOwn(IFLY_DEFS,p.kind)){
        if(!this._canReadIFly(p.epoch,p.title))return;
        const [def,vars,source]=IFLY_DEFS[p.kind],values={};
        if(p.def!==def)return;
        for(const [key] of vars){const n=data.readFloat64();values[key]=Number.isFinite(n)?n:null;}
        const title=cleanTitle(data.readString256());
        if(title!==p.title||title!==this.title){this._invalidateIdentity('ifly-title-mismatch');return;}
        this._lastExtraRequest[p.kind]=id;
        this._iflyFrames[p.kind]={title,epoch:p.epoch,t:now,sequence:id,source,values};
        return;
      }
      if(p.kind==='a350lights'){
        if(!this._canReadA350Lights(p.epoch)||p.title!==this.title)return;
        const s={};
        for(const [key] of A350_LIGHT_VARS)s[key]=data.readFloat64();
        const title=cleanTitle(data.readString256());
        if(title!==this.title){this._invalidateIdentity('a350-light-title-mismatch');return;}
        const bool=n=>n===0?false:n===1||n===-1?true:null;
        const mask=Number.isInteger(s.mask)&&s.mask>=0&&s.mask<=1023?s.mask:null;
        const navRaw=bool(s.navRaw),navMask=mask===null?null:!!(mask&1);
        const b1=bool(s.eng1),b2=bool(s.eng2);
        const f={title,epoch:p.epoch,t:now,requestAt:p.at,sequence:id,
          nav:bool(s.navExists)===true&&navRaw===navMask?navRaw:null,navExists:bool(s.navExists),
          gs:Number.isFinite(s.gs)?s.gs:null,ias:Number.isFinite(s.ias)?s.ias:null,
          agl:Number.isFinite(s.agl)?s.agl:null,onGround:bool(s.onGround),parkBrake:bool(s.parkBrake),
          eng1:b1===null?null:Number(b1),eng2:b2===null?null:Number(b2)};
        this._lastExtraRequest[p.kind]=id;
        this._a350LightFrame=f;
        if(!parkedA350(f)||!parkedA350(this.genericState)||f.nav===null)this._a350LightHold=null;
        else{
          const hold=this._a350LightHold;
          if(!hold||now-hold.last>MAX_FRAME_AGE||f.nav!==hold.nav)this._a350LightHold={first:now,last:now,count:1,nav:f.nav};
          else {hold.last=now;hold.count++;}
        }
        this.emit('a350LightState',{...f});
        return;
      }
      if(p.title!==this.title||!this._fresh(this.titleAt,now)||!this._fenixTitle(this.title))return;
      let s, title;
      if(p.kind==='detail'){
        if(id<=this._lastDetailRequest)return;
        s=this._readGenericNumbers(data);s.lv={};
        for(const lv of this.lvars){const v=data.readFloat64();s.lv[lv]=Number.isFinite(v)?v:null;}
        title=cleanTitle(data.readString256());
      }else{
        if(p.kind==='xpdr')s=data.readFloat64();
        else if(p.kind==='brakes'){
          const valid=n=>Number.isFinite(n)&&n>=0&&n<=100?n:null;
          s={left:valid(data.readFloat64()),right:valid(data.readFloat64()),t:now};
        }else if(p.kind==='appr'){
          s={};for(const [key] of APPROACH_VARS)s[key]=data.readFloat64();
          s.airport=data.readString8().trim().toUpperCase();s.t=now;
        }else if(p.kind==='monitor'){
          s={};for(const [key] of MONITOR_VARS)s[key]=data.readFloat64();s.t=now;
        }else return;
        title=cleanTitle(data.readString256());
      }
      if(title!==this.title){this._invalidateIdentity('detail-title-mismatch');return;}
      if(p.kind==='detail'){
        this._lastDetailRequest=id;
        const frame={...s,title,titleAt:this.titleAt,t:now,epoch:this.epoch,detailed:true,paused:false};
        if(this._fresh(this._xpdrAt,now))frame.xpdr=this.xpdr;
        if(this.brakes&&this._fresh(this.brakes.t,now,1000))frame.brakes={...this.brakes};
        if(this.appr&&this._fresh(this.appr.t,now,1200))frame.appr={...this.appr};
        if(this.monitor&&this._fresh(this.monitor.t,now,1200))frame.monitor={...this.monitor};
        this.state=frame;
        this.emit('state',frame);
      }else if(p.kind==='xpdr'){
        this._lastExtraRequest[p.kind]=id;
        if(!this._xpdrAt||now>=this._xpdrAt){this.xpdr=Number.isFinite(s)?s:undefined;this._xpdrAt=now;}
      }else{
        this._lastExtraRequest[p.kind]=id;
        if(!this[p.kind]||now>=this[p.kind].t)this[p.kind]=s;
      }
    }catch{
      // Truncated or malformed evidence must not authorize writes.
      if(p.kind==='generic'||p.kind==='detail')this._invalidateIdentity('malformed-frame');
      else if(p.kind==='a350lights'){this._a350LightFrame=null;this._a350LightHold=null;}
      else if(Object.hasOwn(IFLY_DEFS,p.kind)){delete this._iflyFrames[p.kind];this._lastExtraRequest[p.kind]=id;}
      else if(p.kind==='xpdr'){this.xpdr=undefined;this._xpdrAt=null;}
      else if(['brakes','appr','monitor'].includes(p.kind))this[p.kind]=null;
    }
  }

  canWriteFenix(epoch=this.epoch){
    if(!this._isFenixTitle)return !!this.handle;
    const now=Date.now(),s=this.state,g=this.genericState;
    const valid=x=>!!x&&['ias','alt','agl','vs','gs'].every(k=>Number.isFinite(x[k]))&&typeof x.onGround==='boolean';
    if(!valid(s)||!valid(g))return false;
    return !!this.handle&&this.connected&&!this._stopped&&this._simRunning!==false&&!this._simPaused&&
      epoch===this.epoch&&this._fenixTitle(this.title)&&this._fresh(this.titleAt,now)&&
      !!g&&g.epoch===epoch&&g.title===this.title&&this._fresh(g.t,now)&&
      !!s&&s.detailed===true&&s.epoch===epoch&&s.title===this.title&&this._fresh(s.t,now);
  }


  _canReadIFly(epoch,title=this.title){
    const now=Date.now(),g=this.genericState;
    return !!this._isFenixTitle&&!!this.handle&&this.connected&&!this._stopped&&this._simRunning!==false&&!this._simPaused&&
      epoch===this.epoch&&title===this.title&&identifyIFly(title,this.titleAt,now)&&!this._fenixTitle(title)&&
      !!g&&g.epoch===epoch&&g.title===title&&this._fresh(g.t,now);
  }
  _pollIFly(now){
    if(!this._canReadIFly(this.epoch)||now-this._iflyRequestAt<500)return;
    this._iflyRequestAt=now;
    // Optional read-only definitions only after a same-frame iFly identity.
    // Refused LVARs never interrupt the standard telemetry or other profiles.
    for(const [kind,[def,vars]] of Object.entries(IFLY_DEFS)){
      if(!this._iflyDefs.has(kind)){
        try{
          for(const [,name,unit] of vars)this.handle.addToDataDefinition(def,name,unit,SimConnectDataType.FLOAT64);
          this.handle.addToDataDefinition(def,'TITLE',null,SimConnectDataType.STRING256);
          this._iflyDefs.set(kind,true);
        }catch{this._iflyDefs.set(kind,false);}
      }
      if(this._iflyDefs.get(kind)&&this._canReadIFly(this.epoch))this._guardedRequest(kind,def);
    }
  }
  getIFlySamples(epoch=this.epoch){
    if(!this._canReadIFly(epoch))return null;
    const valid=kind=>{const f=this._iflyFrames[kind];return f&&f.epoch===epoch&&f.title===this.title&&this._fresh(f.t)?{...f,values:{...f.values}}:null;};
    return {sdk:valid('iflySdk'),flaps:valid('iflyFlaps')};
  }

  _canReadA350Lights(epoch){
    const session=this._a350LightSession;
    return !!session&&session.epoch===epoch&&session.title===this.title&&this._canEnumerateA350(epoch,session.title);
  }

  // Called exclusively by the trusted main process after explicit session
  // V2 confirmation and consent. Never persist or restore automatically.
  enableA350GroundLights(epoch, confirmedTitle){
    if(confirmedTitle!==this.title||!this._canEnumerateA350(epoch,confirmedTitle))return false;
    if(this._canReadA350Lights(epoch))return true;
    if(!this._a350LightDefined){
      if(this._a350LightAttempted)return false;
      this._a350LightAttempted=true;
      try{
        for(const [,name,unit] of A350_LIGHT_VARS)this.handle.addToDataDefinition(DEF_A350_LIGHTS,name,unit,SimConnectDataType.FLOAT64);
        this.handle.addToDataDefinition(DEF_A350_LIGHTS,'TITLE',null,SimConnectDataType.STRING256);
        this._a350LightDefined=true;
      }catch{return false;}
    }
    this._a350LightSession={epoch,title:confirmedTitle};
    return true;
  }

  disableA350GroundLights(){
    this._a350LightSession=null;this._a350LightFrame=null;this._a350LightHold=null;
    for(const [id,p] of this._guardRequests)if(p.kind==='a350lights')this._guardRequests.delete(id);
  }

  getA350LightStatus(epoch){
    if(!this._canReadA350Lights(epoch))return null;
    const f=this._a350LightFrame;
    if(!f||f.epoch!==epoch||f.title!==this.title||!this._fresh(f.t))return null;
    return {...f};
  }

  // Only the candidate NAV action, only while positively parked on ground,
  // engines off. A manual controller must additionally validate cockpit
  // switch/visual behavior; SimConnect state alone is not aircraft proof.
  // Return true for a dispatch, false if already indicated at target.
  setA350Light(epoch,id,on){
    if(id!=='nav'||typeof on!=='boolean')throw Error('Action A350 non autorisée');
    const f=this.getA350LightStatus(epoch),h=this.handle,hold=this._a350LightHold;
    if(!f||f.nav===null||!parkedA350(f)||!parkedA350(this.genericState)||
       !hold||hold.nav!==f.nav||hold.count<3||hold.last-hold.first<500||!this._fresh(hold.last))
      throw Error('A350 : stationnement ou état NAV non confirmé');
    if(f.nav===on)return false;
    // At most ON/OFF/ON in an epoch (qualification then preparation).
    // An opposite fresh post-send state must corroborate the prior action;
    // a failed/timed-out action can never be retried in this session.
    const action='nav:'+on, count=this._a350Sent.get(action)||0, prev=this._a350LastDispatch;
    if(count>=(on?2:1)||prev&&(prev.on===on||f.nav!==prev.on||f.sequence<=prev.sequence||f.requestAt<prev.at))
      throw Error('A350 : action déjà tentée ou transition précédente non confirmée');
    const [eventId,eventName]=A350_NAV_EVENTS[String(on)];
    this._a350Sent.set(action,count+1);
    this._a350LastDispatch={on,sequence:f.sequence,at:Date.now()};
    if(!this._a350Mapped.has(eventId)){
      h.mapClientEventToSimEvent(eventId,eventName);
      this._a350Mapped.add(eventId);
    }
    // Discard all requests which predate the dispatch. Their delayed data
    // cannot count as post-command readback.
    for(const [req,p] of this._guardRequests)if(p.kind==='a350lights')this._guardRequests.delete(req);
    this._a350LightHold=null;
    if(this.handle!==h||!this._canReadA350Lights(epoch))throw Error('A350 : identité changée');
    h.transmitClientEvent(SimConnectConstants.OBJECT_ID_USER,eventId,0,1,EventFlag.EVENT_FLAG_GROUPID_IS_PRIORITY);
    return true;
  }


  async readA350ManualEvidence(epoch,kind){
    const no=status=>({status,kind,values:{}});
    if(typeof kind!=='string'||!Object.hasOwn(MANUAL_A350,kind))return {status:'unsupported',kind:null,values:{}};
    const h=this.handle,title=this.title;
    if(!this._canEnumerateA350(epoch,title))return no('identity-changed');
    if(this._a350Manual)return no('busy');
    const [def,vars]=MANUAL_A350[kind];
    if(!this._a350ManualDefs.has(kind)){
      try{
        for(const [,name,unit] of vars)h.addToDataDefinition(def,name,unit,SimConnectDataType.FLOAT64);
        h.addToDataDefinition(def,'TITLE',null,SimConnectDataType.STRING256);
        this._a350ManualDefs.set(kind,true);
      }catch{this._a350ManualDefs.set(kind,false);}
    }
    if(!this._a350ManualDefs.get(kind))return no('unsupported');
    const requestID=++this._guardSequence;
    return new Promise(resolve=>{
      let done=false,timer;
      const finish=result=>{
        if(done)return;done=true;clearTimeout(timer);
        h.removeListener('simObjectData',onData);
        if(this._a350Manual?.requestID===requestID)this._a350Manual=null;
        resolve(result);
      };
      const onData=d=>{
        if(d?.requestID!==requestID)return;
        if(this.handle!==h||!this._canEnumerateA350(epoch,title)){finish(no('identity-changed'));return;}
        if(d.defineID!==undefined&&d.defineID!==def){finish(no('unsupported'));return;}
        try{
          const values={};
          for(const [key,,,min,max] of vars){
            const x=d.data.readFloat64();
            values[key]=min==='bool'?x===0?false:x===1||x===-1?true:null:
              Number.isFinite(x)&&x>=min&&x<=max&&(!['flapsHandleIndex','lightMask'].includes(key)||Number.isInteger(x))?x:null;
          }
          if(cleanTitle(d.data.readString256())!==title){finish(no('identity-changed'));return;}
          if(kind==='nav'&&(!values.navExists||values.lightMask===null||values.nav!==!!(values.lightMask&1)))values.nav=null;
          finish({status:'observed',kind,t:Date.now(),values});
        }catch{finish(no('unsupported'));}
      };
      this._a350Manual={requestID,cancel:()=>finish(no('identity-changed'))};
      h.on('simObjectData',onData);
      timer=setTimeout(()=>finish(no(this.handle===h&&this._canEnumerateA350(epoch,title)?'timeout':'identity-changed')),1500);
      try{h.requestDataOnSimObject(requestID,def,SimConnectConstants.OBJECT_ID_USER,SimConnectPeriod.ONCE);}
      catch{finish(no('unsupported'));}
    });
  }

  inputDiagnostics(){
    const h=this.handle, supported=typeof h?.enumerateInputEvents==='function'&&typeof h?.getInputEvent==='function';
    // Capability-only diagnostic. No unverified event names, no broad
    // enumeration, no subscriptions, no reads/writes of cockpit events.
    return {supported,enumerationPerformed:false,readOnly:true,reason:supported?'API disponible ; aucun événement avion validé.':'API indisponible ou simulateur non connecté.'};
  }

  _canEnumerateA350(epoch,title=this.title){
    if(!this._isA350Title||!this._isFenixTitle||!this.handle||!this.connected||
       this._stopped||this._simRunning===false||this._simPaused||
       epoch!==this.epoch||title!==this.title||!this._fresh(this.titleAt)||
       !this.genericState||this.genericState.epoch!==epoch||this.genericState.title!==title||
       !this._fresh(this.genericState.t)||this._fenixTitle(title)||is737Related(title))return false;
    try{return this._isA350Title(title)===true;}catch{return false;}
  }

  // Explicit export only: list descriptors, never get/set/subscribe to
  // InputEvent values, enumerate parameters or expose hashes/type metadata.
  // SDK pages are zero-based and complete only when ALL outOf are received.
  async enumerateInputsReadOnly(epoch){
    const no=status=>({status,names:[]});
    const h=this.handle,title=this.title;
    if(!h||typeof h.enumerateInputEvents!=='function'||!this._isA350Title)return no('not-supported');
    if(!this._canEnumerateA350(epoch,title))return no('identity-changed');
    if(this._inputDiagnostic)return no('busy');
    const req=++this._guardSequence;
    return new Promise(resolve=>{
      const pages=new Set(),names=new Set();
      let totalPages=null,rawCount=0,truncated=false,finished=false,timer;
      const finish=(status)=>{
        if(finished)return;
        finished=true;clearTimeout(timer);
        h.removeListener('inputEventsList',onPage);
        if(this._inputDiagnostic?.req===req)this._inputDiagnostic=null;
        if(status==='enumerated'&&this.handle===h&&this._canEnumerateA350(epoch,title))
          resolve({status,names:[...names].sort(),truncated});
        else resolve(no(status==='enumerated'?'identity-changed':status));
      };
      const onPage=page=>{
        if(page?.requestID!==req)return;
        if(this.handle!==h||!this._canEnumerateA350(epoch,title)){finish('identity-changed');return;}
        const n=page.entryNumber,total=page.outOf,count=page.arraySize,rows=page.inputEventDescriptors;
        if(!Number.isInteger(total)||total<1||total>128||!Number.isInteger(n)||n<0||n>=total||
           !Number.isInteger(count)||count<0||count>4096||!Array.isArray(rows)||rows.length!==count||
           (totalPages!==null&&total!==totalPages)){finish('invalid-data');return;}
        totalPages=total;
        if(pages.has(n))return;
        pages.add(n);rawCount+=count;
        if(rawCount>20000){finish('invalid-data');return;}
        for(const row of rows){
          if(typeof row?.name!=='string')continue;
          const name=row.name;
          if(!/^[A-Za-z0-9_.:-]{1,128}$/.test(name))continue;
          if(names.size<1000||names.has(name))names.add(name);
          else truncated=true;
        }
        if(pages.size===totalPages)finish('enumerated');
      };
      this._inputDiagnostic={req,cancel:()=>finish('identity-changed')};
      h.on('inputEventsList',onPage);
      timer=setTimeout(()=>finish(this.handle===h&&this._canEnumerateA350(epoch,title)?'timeout':'identity-changed'),3000);
      try{h.enumerateInputEvents(req);}catch{finish('not-supported');}
    });
  }

  /** Écrit une variable L: par SimConnect (définition de données dédiée). */
  writeLvar(name, value, epoch) {
    if(this._isFenixTitle&&!this.canWriteFenix(epoch))throw new Error('écriture Fenix interdite : identité non confirmée');
    if (!this.handle) throw new Error('simulateur non connecté');
    let def = this._writeDefs.get(name);
    if (!def) {
      def = nextTempDef++;
      this.handle.addToDataDefinition(def, `L:${name}`, 'number', SimConnectDataType.FLOAT64);
      this._writeDefs.set(name, def);
    }
    const buf = new RawBuffer(8);
    buf.writeFloat64(value);
    this.handle.setDataOnSimObject(def, SimConnectConstants.OBJECT_ID_USER, { buffer: buf, arrayCount: 0, tagged: false });
  }

  // Événement standard du simulateur (ex. XPNDR_SET pour le code transpondeur, en BCD).
  sendEvent(name, value, epoch) {
    if(this._isFenixTitle&&!this.canWriteFenix(epoch))throw new Error('événement Fenix interdit : identité non confirmée');
    if (!this.handle) throw new Error('simulateur non connecté');
    let id = this._simEvents.get(name);
    if (id === undefined) {
      id = 500 + this._simEvents.size;
      this.handle.mapClientEventToSimEvent(id, name);
      this._simEvents.set(name, id);
    }
    this.handle.transmitClientEvent(SimConnectConstants.OBJECT_ID_USER, id, value, 1, EventFlag.EVENT_FLAG_GROUPID_IS_PRIORITY);
  }

  readLvar(name) {
    if(this._isFenixTitle&&!this.canWriteFenix())return null;
    const v = this.state.lv ? this.state.lv[name] : undefined;
    return Number.isFinite(v) ? v : null;
  }
}

module.exports = { Sim, SIMVARS, A350_LIGHT_VARS };
