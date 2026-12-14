'use strict';
let status={active:false,lastCheckedAt:null,nextCheckAt:null,lastCompletedAt:null,lastFailureAt:null,lastFailureCode:null};

// One wake-up at each minute boundary, including after sleep/clock changes.
// Startup drains overdue work immediately; the delivery runner is single-flight.
function startReportEmailWorker(run,{now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout,onError=error=>console.warn('[report-email-schedules]',error.code || error.message)}={}) {
    let timer,stopped=false,inFlight=null;
    status={active:true,lastCheckedAt:null,nextCheckAt:null,lastCompletedAt:null,lastFailureAt:null,lastFailureCode:null};
    const invoke=()=>{
        if(stopped) return Promise.resolve();
        if(inFlight) return inFlight;
        const finish=result=>{
            if(stopped) return;
            status.lastCompletedAt=new Date(now()).toISOString();
            if(result?.errors>0){status.lastFailureAt=status.lastCompletedAt;status.lastFailureCode='REPORT_EMAIL_DELIVERY_FAILED';}
        };
        const fail=error=>{
            if(stopped) return;
            status.lastFailureAt=new Date(now()).toISOString();
            status.lastFailureCode='REPORT_EMAIL_WORKER_FAILED';
            onError(error);
        };
        const current=Promise.resolve().then(()=>{
            if(stopped){ if(inFlight===current) inFlight=null; return; }
            status.lastCheckedAt=new Date(now()).toISOString();
            let result;
            try { result=run(); }
            catch(error){ if(inFlight===current) inFlight=null; fail(error); return; }
            if(result && typeof result.then==='function') {
                return result.then(finish, fail).finally(()=>{ if(inFlight===current) inFlight=null; });
            }
            if(inFlight===current) inFlight=null;
            finish(result);
        });
        inFlight=current;
        return current;
    };
    function arm() {
        if(stopped) return;
        const time=now(),delay=60_000-((time%60_000+60_000)%60_000);
        status.nextCheckAt=new Date(time+delay).toISOString();
        timer=setTimer(()=>{arm();void invoke();},delay);
        timer.unref?.();
    }
    arm();void invoke();
    return ()=>{stopped=true;clearTimer(timer);status={...status,active:false,nextCheckAt:null};};
}
function reportEmailWorkerStatus(){return {...status};}
module.exports={startReportEmailWorker,reportEmailWorkerStatus};
