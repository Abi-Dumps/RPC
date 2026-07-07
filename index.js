(()=>{
"use strict";
var $=(()=>{

// ── helpers ───────────────────────────────────────────────────────────────────
var sleep=function(ms){return new Promise(function(r){setTimeout(r,ms);});};
var rnd=function(a,b){return Math.floor(Math.random()*(b-a+1))+a;};

// ── state ─────────────────────────────────────────────────────────────────────
var Dispatcher,RunStore,RestAPI;
var activeGame=null;
var refreshTimer=null;

// ── Patcher — monkey-patches RunningGameStore ─────────────────────────────────
var Patcher={
    games:[],_realGames:null,_realPID:null,active:false,
    init:function(store){
        if(!store)return;
        this._realGames=store.getRunningGames;
        this._realPID=store.getGameForPID;
    },
    _toggle:function(on){
        if(!RunStore)return;
        if(on&&!this.active){
            var self=this;
            RunStore.getRunningGames=function(){return self.games.concat(self._realGames?self._realGames.call(RunStore):[]);};
            if(this._realPID)RunStore.getGameForPID=function(pid){return self.games.find(function(g){return g.pid===pid;})||self._realPID.call(RunStore,pid);};
            this.active=true;
        }else if(!on&&this.active){
            if(this._realGames)RunStore.getRunningGames=this._realGames;
            if(this._realPID)RunStore.getGameForPID=this._realPID;
            this.active=false;
        }
    },
    add:function(g){
        if(this.games.some(function(x){return x.pid===g.pid;}))return;
        this.games.push(g);this._toggle(true);
        try{Dispatcher&&Dispatcher.dispatch({type:"RUNNING_GAMES_CHANGE",
            added:[g],removed:[],games:RunStore?RunStore.getRunningGames():[]});}catch(_){}
    },
    remove:function(g){
        var before=this.games.length;
        this.games=this.games.filter(function(x){return x.pid!==g.pid;});
        if(this.games.length===before)return;
        try{Dispatcher&&Dispatcher.dispatch({type:"RUNNING_GAMES_CHANGE",
            added:[],removed:[g],games:RunStore?RunStore.getRunningGames():[]});}catch(_){}
        if(!this.games.length)this._toggle(false);
    },
    clean:function(){
        var self=this;
        this.games.forEach(function(g){
            try{Dispatcher&&Dispatcher.dispatch({type:"RUNNING_GAMES_CHANGE",
                added:[],removed:[g],games:[]});}catch(_){}
        });
        this.games=[];this._toggle(false);
    }
};

// ── modules ───────────────────────────────────────────────────────────────────
function loadModules(){
    var m=vendetta.metro;
    var fp=function(){try{return m.findByProps.apply(m,arguments);}catch(_){return null;}};
    var fs=function(n){try{return m.findByStoreName(n);}catch(_){return null;}};
    Dispatcher=fp("dispatch","subscribe","flushWaitQueue")||fp("_subscriptions","subscribe");
    RunStore=fs("RunningGameStore");
    RestAPI=fp("getAPIBaseURL","post","get")||fp("get","post","del");
    if(!Dispatcher){console.error("[RPC] Dispatcher not found");return false;}
    if(RunStore)Patcher.init(RunStore);
    else console.warn("[RPC] RunningGameStore not found — presence may not show");
    return true;
}

// ── spoof desktop Linux ───────────────────────────────────────────────────────
function spoofBuildInfo(){
    try{
        var fp=vendetta.metro.findByProps;
        var bi=fp("getClientBuildNumber")||fp("clientVersion","releaseChannel");
        if(bi){
            if(bi.getOSType)bi.getOSType=function(){return "linux";};
            if(bi.getClientBuildNumber)bi.getClientBuildNumber=function(){return 9999;};
        }
        var sp=fp("getSuperPropertiesTracking")||fp("superProperties","os");
        if(sp&&sp.superProperties){
            var orig=sp.superProperties;
            Object.defineProperty(sp,"superProperties",{
                get:function(){
                    var o=Object.assign({},orig);
                    o.os="Linux";o.os_version="";o.client_build_number=9999;
                    o.client_version="0.0.9999";o.release_channel="stable";
                    o.system_locale=o.system_locale||"en-US";
                    delete o.client_app_state;delete o.device;delete o.device_vendor_id;
                    return o;
                },configurable:true});
        }
    }catch(e){console.warn("[RPC] spoofBuildInfo failed:",e);}
}

// ── config / storage ──────────────────────────────────────────────────────────
var DEFS={
    APP_NAME:"",APP_ID:"",DETAILS:"",STATE:"",
    LARGE_IMAGE:"",LARGE_TEXT:"",SMALL_IMAGE:"",SMALL_TEXT:"",
    ICON_URL:"",// external image URL (used when no App ID asset is set)
    BUTTON1_LABEL:"",BUTTON1_URL:"",BUTTON2_LABEL:"",BUTTON2_URL:"",
    SHOW_ELAPSED:true,AUTO_START:false
};
var stor=null;
function initStorage(){
    try{stor=vendetta.plugin.storage;for(var k in DEFS)if(stor[k]===undefined)stor[k]=DEFS[k];}
    catch(_){stor=Object.assign({},DEFS);}
}
function cfg(k){return stor?stor[k]:DEFS[k];}
function setcfg(k,v){if(stor)stor[k]=v;}

// ── log ───────────────────────────────────────────────────────────────────────
function log(msg,lvl){
    console.log("[CustomRPC]["+(lvl||"info")+"] "+msg);
    try{vendetta.ui.toasts.showToast("RPC: "+msg,lvl==="success"?1:lvl==="err"?2:0);}catch(_){}
}

// ── fetch app data from Discord API ───────────────────────────────────────────
async function fetchAppIcon(appId){
    if(!appId||!RestAPI)return null;
    try{
        var r=await RestAPI.get({url:'/applications/public?application_ids='+appId});
        var app=r&&r.body&&r.body[0];
        return app&&app.icon?{icon:app.icon,name:app.name}:null;
    }catch(_){return null;}
}

// ── start presence ────────────────────────────────────────────────────────────
async function startPresence(){
    if(activeGame){log("Already active!","warn");return;}
    var name=cfg("APP_NAME");
    if(!name){log("Set a game name first!","warn");return;}

    var appId=cfg("APP_ID")||"0";
    var pid=rnd(2500,12500)*4;
    var startTime=Date.now();

    // Build game object for RunningGameStore
    var safeName=name.replace(/[^a-zA-Z0-9 ]/g,"").trim()||"Game";
    var exe=safeName.replace(/\s+/g,"")+".exe";
    var game={
        id:appId,name:name,icon:null,pid:pid,pidPath:[pid],
        processName:name,start:startTime,
        exeName:exe,exePath:"c:/program files/"+safeName.toLowerCase()+"/"+exe,
        cmdLine:"C:\\Program Files\\"+safeName+"\\"+exe,
        executables:[{os:"win32",name:exe,is_launcher:false}],
        windowHandle:0,fullscreenType:0,overlay:true,sandboxed:false,hidden:false,isLauncher:false
    };

    // Try to fetch real icon if appId is provided
    if(appId!=="0"){
        var appData=await fetchAppIcon(appId);
        if(appData){game.icon=appData.icon;if(!name)game.name=appData.name;}
    }

    // Inject into RunningGameStore
    Patcher.add(game);
    activeGame=game;

    // Build rich activity payload
    var activity={application_id:appId!=="0"?appId:undefined,name:name,type:0};
    if(cfg("DETAILS"))activity.details=cfg("DETAILS");
    if(cfg("STATE"))activity.state=cfg("STATE");
    if(cfg("SHOW_ELAPSED"))activity.timestamps={start:startTime};

    // Assets
    // Priority: 1) keyed assets (needs valid App ID)  2) external ICON_URL via mp:external/
    var hasKeyedAssets=appId!=="0"&&(cfg("LARGE_IMAGE")||cfg("SMALL_IMAGE"));
    var hasExternalIcon=cfg("ICON_URL")&&cfg("ICON_URL").startsWith("http");
    if(hasKeyedAssets||hasExternalIcon){
        activity.assets={};
        if(hasKeyedAssets){
            if(cfg("LARGE_IMAGE"))activity.assets.large_image=cfg("LARGE_IMAGE");
            if(cfg("LARGE_TEXT"))activity.assets.large_text=cfg("LARGE_TEXT");
            if(cfg("SMALL_IMAGE"))activity.assets.small_image=cfg("SMALL_IMAGE");
            if(cfg("SMALL_TEXT"))activity.assets.small_text=cfg("SMALL_TEXT");
        }else if(hasExternalIcon){
            // mp:external/ lets Discord render any HTTPS image URL directly
            activity.assets.large_image="mp:external/"+encodeURIComponent(cfg("ICON_URL"));
            if(cfg("LARGE_TEXT"))activity.assets.large_text=cfg("LARGE_TEXT");
        }
    }

    // Buttons
    var buttons=[];var metadata={button_urls:[]};
    if(cfg("BUTTON1_LABEL")&&cfg("BUTTON1_URL")){
        buttons.push(cfg("BUTTON1_LABEL"));metadata.button_urls.push(cfg("BUTTON1_URL"));
    }
    if(cfg("BUTTON2_LABEL")&&cfg("BUTTON2_URL")){
        buttons.push(cfg("BUTTON2_LABEL"));metadata.button_urls.push(cfg("BUTTON2_URL"));
    }
    if(buttons.length){activity.buttons=buttons;activity.metadata=metadata;}

    // Dispatch RPC activity
    try{Dispatcher.dispatch({type:"LOCAL_ACTIVITY_UPDATE",
        socketId:null,pid:pid,activity:activity});}catch(_){}

    // Re-dispatch every 30s to keep presence alive
    refreshTimer=setInterval(function(){
        if(!activeGame)return;
        try{Dispatcher.dispatch({type:"LOCAL_ACTIVITY_UPDATE",
            socketId:null,pid:pid,activity:activity});}catch(_){}
    },30000);

    log('Playing "'+name+'"',"success");
}

// ── stop presence ─────────────────────────────────────────────────────────────
function stopPresence(){
    if(!activeGame){log("Not active.","warn");return;}
    if(refreshTimer){clearInterval(refreshTimer);refreshTimer=null;}
    try{Dispatcher.dispatch({type:"LOCAL_ACTIVITY_UPDATE",
        socketId:null,pid:9999,activity:null});}catch(_){}
    Patcher.remove(activeGame);
    activeGame=null;
    log("Presence cleared.","success");
}

// ── presets ───────────────────────────────────────────────────────────────────
var PRESETS=[
    {label:"Minecraft",name:"Minecraft",id:"356875570916753438"},
    {label:"Valorant",name:"VALORANT",id:"700136079562375258"},
    {label:"GTA V",name:"Grand Theft Auto V",id:"356876176465199104"},
    {label:"Fortnite",name:"Fortnite",id:"432980957394370572"},
    {label:"Roblox",name:"Roblox",id:"363445589247131668"},
    {label:"Genshin Impact",name:"Genshin Impact",id:"762434991303950386"},
    {label:"League of Legends",name:"League of Legends",id:"401518684763586560"},
    {label:"Apex Legends",name:"Apex Legends",id:"544098364343959564"},
    {label:"CS2",name:"Counter-Strike 2",id:"1158156325710045184"},
    {label:"Cyberpunk 2077",name:"Cyberpunk 2077",id:"364313997048693760"},
    {label:"GTA 6",name:"Grand Theft Auto VI",id:"",
        icon:"https://upload.wikimedia.org/wikipedia/en/a/a5/Grand_Theft_Auto_VI_logo.png"},
    {label:"Spotify",name:"Spotify",id:"spotify:1"},
    {label:"Visual Studio Code",name:"Visual Studio Code",id:"383226320970055681"},
    {label:"Custom...",name:"",id:""}
];

// ── settings UI ───────────────────────────────────────────────────────────────
function settings(){
    var React=vendetta.metro.common.React;
    var RN=vendetta.metro.common.ReactNative;
    var e=React.createElement;
    var V=RN.View,T=RN.Text,TI=RN.TextInput,SW=RN.Switch,
        TO=RN.TouchableOpacity,SV=RN.ScrollView;

    var [isActive,setActive]=React.useState(!!activeGame);
    var [appName,setAppName]=React.useState(cfg("APP_NAME"));
    var [appId,setAppId]=React.useState(cfg("APP_ID"));
    var [details,setDetails]=React.useState(cfg("DETAILS"));
    var [state,setState]=React.useState(cfg("STATE"));
    var [largeImg,setLargeImg]=React.useState(cfg("LARGE_IMAGE"));
    var [largeTxt,setLargeTxt]=React.useState(cfg("LARGE_TEXT"));
    var [smallImg,setSmallImg]=React.useState(cfg("SMALL_IMAGE"));
    var [smallTxt,setSmallTxt]=React.useState(cfg("SMALL_TEXT"));
    var [btn1Lbl,setBtn1Lbl]=React.useState(cfg("BUTTON1_LABEL"));
    var [btn1Url,setBtn1Url]=React.useState(cfg("BUTTON1_URL"));
    var [btn2Lbl,setBtn2Lbl]=React.useState(cfg("BUTTON2_LABEL"));
    var [btn2Url,setBtn2Url]=React.useState(cfg("BUTTON2_URL"));
    var [iconUrl,setIconUrl]=React.useState(cfg("ICON_URL"));
    var [elapsed,setElapsed]=React.useState(cfg("SHOW_ELAPSED"));
    var [autoStart,setAutoStart]=React.useState(cfg("AUTO_START"));
    var [tick,setTick]=React.useState(0);

    // Sync to storage on every change
    function upd(key,val,setter){setter(val);setcfg(key,val);}

    var S={
        wrap:{flex:1,backgroundColor:"#1e1f22",padding:16},
        hdr:{color:"#57f287",fontSize:22,fontWeight:"800",marginBottom:2},
        sub:{color:"#9ea3ac",fontSize:12,marginBottom:16},
        sec:{color:"#9ea3ac",fontSize:10,fontWeight:"700",textTransform:"uppercase",
            letterSpacing:1,marginTop:18,marginBottom:8},
        row:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",
            paddingVertical:10,borderBottomWidth:1,borderBottomColor:"#ffffff10"},
        lbl:{color:"#e8e9ed",fontSize:14,flex:1},
        slbl:{color:"#72767d",fontSize:11,marginTop:2},
        input:{backgroundColor:"#2b2d31",color:"#e8e9ed",borderRadius:8,
            paddingHorizontal:12,paddingVertical:10,fontSize:14,
            borderWidth:1,borderColor:"#ffffff15",marginBottom:10},
        inputLabel:{color:"#b5bac1",fontSize:12,fontWeight:"600",marginBottom:4},
        btn:{borderRadius:12,paddingVertical:14,alignItems:"center",marginTop:12},
        gbtn:{backgroundColor:"#248046"},sbtn:{backgroundColor:"#da373c"},
        btxt:{color:"#fff",fontWeight:"800",fontSize:16},
        // presets
        presetWrap:{flexDirection:"row",flexWrap:"wrap",gap:8,marginBottom:12},
        preset:{backgroundColor:"#2b2d31",borderRadius:8,paddingHorizontal:12,
            paddingVertical:8,borderWidth:1,borderColor:"#ffffff10"},
        presetActive:{borderColor:"#57f287",backgroundColor:"#57f28715"},
        presetTxt:{color:"#b5bac1",fontSize:12,fontWeight:"600"},
        presetTxtActive:{color:"#57f287"},
        // preview card
        card:{backgroundColor:"#232428",borderRadius:12,padding:14,marginTop:12,
            borderLeftWidth:4,borderLeftColor:"#57f287"},
        cardTitle:{color:"#57f287",fontSize:11,fontWeight:"700",
            textTransform:"uppercase",letterSpacing:1,marginBottom:8},
        cardName:{color:"#fff",fontSize:16,fontWeight:"700"},
        cardDetail:{color:"#b5bac1",fontSize:13,marginTop:2},
        cardTime:{color:"#72767d",fontSize:11,marginTop:6},
        cardBtnRow:{flexDirection:"row",gap:8,marginTop:8},
        cardBtn:{backgroundColor:"#4e5058",borderRadius:4,paddingHorizontal:12,
            paddingVertical:6,flex:1,alignItems:"center"},
        cardBtnTxt:{color:"#e8e9ed",fontSize:12,fontWeight:"600"},
    };

    function InputField(label,value,setter,storKey,placeholder,extra){
        return e(V,{style:{marginBottom:2}},
            e(T,{style:S.inputLabel},label),
            e(TI,Object.assign({style:S.input,value:value,
                onChangeText:function(v){upd(storKey,v,setter);},
                placeholder:placeholder||"",placeholderTextColor:"#555",
                autoCapitalize:"none",autoCorrect:false},extra||{}))
        );
    }

    function SwitchRow(label,sub2,val,onChange){
        return e(V,{style:S.row},
            e(V,{style:{flex:1}},e(T,{style:S.lbl},label),sub2&&e(T,{style:S.slbl},sub2)),
            e(SW,{value:val,onValueChange:onChange,
                thumbColor:val?"#57f287":"#72767d",
                trackColor:{true:"#57f28760",false:"#36393f"}})
        );
    }

    // Preview card
    function Preview(){
        var n=appName||"No Game Set";
        return e(V,{style:S.card},
            e(T,{style:S.cardTitle},"PREVIEW"),
            e(T,{style:S.cardName},n),
            details?e(T,{style:S.cardDetail},details):null,
            state?e(T,{style:S.cardDetail},state):null,
            elapsed?e(T,{style:S.cardTime},"00:00 elapsed"):null,
            (btn1Lbl||btn2Lbl)?e(V,{style:S.cardBtnRow},
                btn1Lbl?e(V,{style:S.cardBtn},e(T,{style:S.cardBtnTxt},btn1Lbl)):null,
                btn2Lbl?e(V,{style:S.cardBtn},e(T,{style:S.cardBtnTxt},btn2Lbl)):null
            ):null
        );
    }

    return e(SV,{style:S.wrap},
        e(T,{style:S.hdr},"🎮 Custom RPC"),
        e(T,{style:S.sub},"Rich Presence on mobile — show any game on your profile"),

        // Control
        isActive
            ?e(TO,{style:[S.btn,S.sbtn],onPress:function(){stopPresence();setActive(false);}},
                e(T,{style:S.btxt},"⏹  STOP PRESENCE"))
            :e(TO,{style:[S.btn,S.gbtn],onPress:function(){
                startPresence().then(function(){setActive(true);}).catch(function(err){console.error(err);});
            }},e(T,{style:S.btxt},"▶  START PRESENCE")),

        Preview(),

        // Presets
        e(T,{style:S.sec},"Quick Presets"),
        e(V,{style:S.presetWrap},
            PRESETS.map(function(p){
                var isSel=appName===p.name&&(appId===p.id||(!p.id&&!appId));
                return e(TO,{key:p.label,style:[S.preset,isSel&&S.presetActive],
                    onPress:function(){
                        upd("APP_NAME",p.name,setAppName);
                        upd("APP_ID",p.id,setAppId);
                        // Load external icon URL if preset has one
                        if(p.icon){upd("ICON_URL",p.icon,setIconUrl);}
                        else{upd("ICON_URL","",setIconUrl);}
                        setTick(function(t){return t+1;});
                    }},
                    e(T,{style:[S.presetTxt,isSel&&S.presetTxtActive]},p.label)
                );
            })
        ),

        // Main fields
        e(T,{style:S.sec},"Game Info"),
        InputField("Game Name",appName,setAppName,"APP_NAME","e.g. Minecraft"),
        InputField("Application ID (optional)",appId,setAppId,"APP_ID","Discord App ID for icons"),
        InputField("Details",details,setDetails,"DETAILS","e.g. In Main Menu"),
        InputField("State",state,setState,"STATE","e.g. Solo — 1 of 1"),

        // Assets
        e(T,{style:S.sec},"Assets"),
        InputField("External Icon URL",iconUrl,setIconUrl,"ICON_URL","https://... (auto-set by presets with icons)"),
        InputField("Large Image Key",largeImg,setLargeImg,"LARGE_IMAGE","Asset key (overrides URL if App ID set)"),
        InputField("Large Image Text",largeTxt,setLargeTxt,"LARGE_TEXT","Hover text"),
        InputField("Small Image Key",smallImg,setSmallImg,"SMALL_IMAGE","Asset name"),
        InputField("Small Image Text",smallTxt,setSmallTxt,"SMALL_TEXT","Hover text"),

        // Buttons
        e(T,{style:S.sec},"Buttons (max 2)"),
        InputField("Button 1 Label",btn1Lbl,setBtn1Lbl,"BUTTON1_LABEL","e.g. Join Game"),
        InputField("Button 1 URL",btn1Url,setBtn1Url,"BUTTON1_URL","https://..."),
        InputField("Button 2 Label",btn2Lbl,setBtn2Lbl,"BUTTON2_LABEL","e.g. Watch Stream"),
        InputField("Button 2 URL",btn2Url,setBtn2Url,"BUTTON2_URL","https://..."),

        // Toggles
        e(T,{style:S.sec},"Options"),
        SwitchRow("Show Elapsed Time","Display play time on your profile",elapsed,
            function(v){upd("SHOW_ELAPSED",v,setElapsed);}),
        SwitchRow("Auto-start on Load","Start presence when plugin loads",autoStart,
            function(v){upd("AUTO_START",v,setAutoStart);}),

        e(V,{style:{height:40}})
    );
}

// ── plugin exports ────────────────────────────────────────────────────────────
var _unregSection=null;

function onLoad(){
    initStorage();
    if(!loadModules())return;
    spoofBuildInfo();
    try{
        var reg=vendetta.ui.settings&&vendetta.ui.settings.registerSection;
        if(typeof reg==="function"){
            _unregSection=reg({name:"Custom RPC",render:settings});
        }
    }catch(e){console.warn("[RPC] registerSection failed:",e);}
    // Auto-start if enabled
    if(cfg("AUTO_START")&&cfg("APP_NAME")){
        setTimeout(function(){startPresence().catch(console.error);},2000);
    }
    log("Custom RPC loaded 🎮");
}

function onUnload(){
    stopPresence();
    try{if(typeof _unregSection==="function")_unregSection();}catch(_){}
}

return {onLoad:onLoad,onUnload:onUnload,settings:settings};
})();
return $;
})();
